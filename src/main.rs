//! Sonora — a self-hosted music streaming server with a phone-friendly web UI.

mod admin;
mod auth;
mod autotag;
mod library;
mod presence;
mod stream;
mod userdata;

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use auth::{Auth, Authed, admin_cookie, session_cookie};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use library::{Album, Artist, Cover, Library, Track};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

const INDEX_HTML: &str = include_str!("../web/index.html");
const STYLES_CSS: &str = include_str!("../web/styles.css");
const APP_JS: &str = include_str!("../web/app.js");
const ADMIN_HTML: &str = include_str!("../web/admin.html");
const ADMIN_CSS: &str = include_str!("../web/admin.css");
const ADMIN_JS: &str = include_str!("../web/admin.js");
const ICON_SVG: &str = include_str!("../web/icon.svg");
const MANIFEST: &str = include_str!("../web/manifest.webmanifest");
const APPLE_ICON: &[u8] = include_bytes!("../web/apple-touch-icon.png");
const ICON_192: &[u8] = include_bytes!("../web/icon-192.png");
const ICON_512: &[u8] = include_bytes!("../web/icon-512.png");
const SW_JS: &str = include_str!("../web/sw.js");

pub(crate) struct AppState {
    pub(crate) library: std::sync::RwLock<Library>,
    pub(crate) covers: std::sync::RwLock<HashMap<String, Cover>>,
    pub(crate) artist_images: std::sync::RwLock<HashMap<String, Cover>>,
    pub(crate) artist_images_dir: PathBuf,
    pub(crate) music_dir: PathBuf,
    pub(crate) scan_lock: Mutex<()>,
    pub(crate) autotag_lock: Mutex<()>,
    pub(crate) fingerprint: AtomicU64,
    pub(crate) auth: Auth,
    pub(crate) ffmpeg: Option<PathBuf>,
    pub(crate) userdata: std::sync::RwLock<userdata::UserData>,
    pub(crate) userdata_path: PathBuf,
    pub(crate) presence: std::sync::RwLock<presence::Presence>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryResponse {
    tracks: Vec<Track>,
    albums: Vec<Album>,
    artists: Vec<Artist>,
    total_duration: f64,
    scanned_at: String,
    music_dir: String,
    scan_errors: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScanResponse {
    tracks: usize,
    albums: usize,
    duration: f64,
    scan_errors: usize,
    scanned_at: String,
}

fn library_snapshot(state: &AppState) -> LibraryResponse {
    let library = state.library.read().unwrap();
    LibraryResponse {
        tracks: library.tracks.clone(),
        albums: library.albums.clone(),
        artists: library.artists.clone(),
        total_duration: library.total_duration,
        scanned_at: library.scanned_at.clone(),
        music_dir: state.music_dir.to_string_lossy().to_string(),
        scan_errors: library.scan_errors,
    }
}

fn scan_response(state: &AppState) -> ScanResponse {
    let library = state.library.read().unwrap();
    ScanResponse {
        tracks: library.tracks.len(),
        albums: library.albums.len(),
        duration: library.total_duration,
        scan_errors: library.scan_errors,
        scanned_at: library.scanned_at.clone(),
    }
}

/// Transforme un nom d'artiste en identifiant de fichier :
/// minuscules, accents retirés, tout ce qui n'est pas alphanumérique devient « - ».
/// Doit rester identique à `slug()` dans `scripts/fetch-artist-images.py`.
pub(crate) fn artist_slug(name: &str) -> String {
    let mut slug = String::new();
    let mut pending_dash = false;
    for ch in name.chars() {
        let lower = ch.to_lowercase().next().unwrap_or(ch);
        let plain = match lower {
            'à' | 'â' | 'ä' | 'á' | 'ã' | 'å' => Some('a'),
            'ç' => Some('c'),
            'é' | 'è' | 'ê' | 'ë' => Some('e'),
            'í' | 'ì' | 'î' | 'ï' => Some('i'),
            'ñ' => Some('n'),
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' => Some('o'),
            'ú' | 'ù' | 'û' | 'ü' => Some('u'),
            'ý' | 'ÿ' => Some('y'),
            c if c.is_ascii_alphanumeric() => Some(c),
            _ => None,
        };
        match plain {
            Some(c) => {
                if pending_dash && !slug.is_empty() {
                    slug.push('-');
                }
                pending_dash = false;
                slug.push(c);
            }
            None => pending_dash = true,
        }
    }
    slug
}

/// Charge les photos d'artistes depuis `~/.config/sonora/artist-images/<slug>.jpg`.
fn load_artist_images(dir: &FsPath) -> HashMap<String, Cover> {
    let mut images = HashMap::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return images;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let mime = match path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref()
        {
            Some("jpg") | Some("jpeg") => "image/jpeg",
            Some("png") => "image/png",
            Some("webp") => "image/webp",
            _ => continue,
        };
        if let Ok(bytes) = std::fs::read(&path) {
            if !bytes.is_empty() {
                images.insert(
                    stem.to_lowercase(),
                    Cover {
                        mime: mime.to_string(),
                        bytes: Arc::new(bytes),
                    },
                );
            }
        }
    }
    images
}

fn apply_artist_images(artists: &mut [Artist], images: &HashMap<String, Cover>) {
    for artist in artists {
        let slug = artist_slug(&artist.name);
        artist.image = images.contains_key(&slug).then_some(slug);
    }
}

pub(crate) async fn rescan(state: &Arc<AppState>) -> Result<ScanResponse, String> {
    let _guard = state.scan_lock.lock().await;
    let dir = state.music_dir.clone();
    let images_dir = state.artist_images_dir.clone();
    let (result, images) = tokio::task::spawn_blocking(move || {
        let mut result = library::scan(&dir);
        let images = load_artist_images(&images_dir);
        apply_artist_images(&mut result.library.artists, &images);
        (result, images)
    })
    .await
    .map_err(|err| format!("Tâche de scan interrompue: {err}"))?;

    *state.library.write().unwrap() = result.library;
    *state.covers.write().unwrap() = result.covers;
    *state.artist_images.write().unwrap() = images;

    let fingerprint = {
        let dir = state.music_dir.clone();
        tokio::task::spawn_blocking(move || library::fingerprint(&dir))
            .await
            .unwrap_or(0)
    };
    state.fingerprint.store(fingerprint, Ordering::Relaxed);

    Ok(scan_response(state))
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async fn index() -> Response {
    page(INDEX_HTML, "text/html; charset=utf-8", "no-cache")
}

async fn styles() -> Response {
    page(STYLES_CSS, "text/css; charset=utf-8", "no-cache")
}

async fn app_js() -> Response {
    page(APP_JS, "text/javascript; charset=utf-8", "no-cache")
}

async fn icon() -> Response {
    page(ICON_SVG, "image/svg+xml", "public, max-age=86400")
}

async fn manifest() -> Response {
    page(
        MANIFEST,
        "application/manifest+json",
        "public, max-age=3600",
    )
}

async fn apple_icon() -> Response {
    png(APPLE_ICON)
}

async fn icon_192() -> Response {
    png(ICON_192)
}

async fn icon_512() -> Response {
    png(ICON_512)
}

fn png(bytes: &'static [u8]) -> Response {
    let mut response = Response::new(Body::from(bytes));
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    response
}

async fn service_worker() -> Response {
    let mut response = page(SW_JS, "text/javascript; charset=utf-8", "no-cache");
    response.headers_mut().insert(
        "Service-Worker-Allowed",
        HeaderValue::from_static("/"),
    );
    response
}

async fn admin_page() -> Response {
    page(ADMIN_HTML, "text/html; charset=utf-8", "no-cache")
}

async fn admin_styles() -> Response {
    page(ADMIN_CSS, "text/css; charset=utf-8", "no-cache")
}

async fn admin_js() -> Response {
    page(ADMIN_JS, "text/javascript; charset=utf-8", "no-cache")
}

#[derive(Deserialize)]
struct LoginRequest {
    password: String,
}

async fn api_login(
    State(state): State<Arc<AppState>>,
    Json(request): Json<LoginRequest>,
) -> Response {
    if state.auth.check_password(&request.password) {
        state.auth.clear_failures();
        let token = state.auth.create_session();
        let mut response = no_store(Json(serde_json::json!({ "ok": true })).into_response());
        response
            .headers_mut()
            .insert(header::SET_COOKIE, session_cookie(&token));
        response
    } else {
        let delay = state.auth.register_failure();
        tokio::time::sleep(delay).await;
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "Mot de passe incorrect" })),
        )
            .into_response()
    }
}

/// Connexion à l'administration : mot de passe distinct quand il est configuré.
async fn api_admin_login(
    State(state): State<Arc<AppState>>,
    Json(request): Json<LoginRequest>,
) -> Response {
    if !state.auth.admin_required() {
        // Pas de mot de passe admin séparé : on retombe sur la connexion normale.
        return api_login(State(state), Json(request)).await;
    }

    if state.auth.check_admin_password(&request.password) {
        state.auth.clear_failures();
        let admin_token = state.auth.create_admin_session();
        // Donne aussi accès à l'écoute pour naviguer entre les deux pages.
        let user_token = state.auth.create_session();
        let mut response = no_store(Json(serde_json::json!({ "ok": true })).into_response());
        let headers = response.headers_mut();
        headers.append(header::SET_COOKIE, admin_cookie(&admin_token));
        headers.append(header::SET_COOKIE, session_cookie(&user_token));
        response
    } else {
        let delay = state.auth.register_failure();
        tokio::time::sleep(delay).await;
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "Mot de passe d'administration incorrect" })),
        )
            .into_response()
    }
}

async fn api_logout(
    State(state): State<Arc<AppState>>,
    headers: axum::http::HeaderMap,
) -> Response {
    if let Some(token) = auth::cookie_token(&headers, auth::COOKIE_NAME) {
        state.auth.destroy_session(&token);
    }
    if let Some(token) = auth::cookie_token(&headers, auth::ADMIN_COOKIE_NAME) {
        state.auth.destroy_admin_session(&token);
    }
    let mut response = no_store(Json(serde_json::json!({ "ok": true })).into_response());
    let headers = response.headers_mut();
    headers.append(header::SET_COOKIE, auth::clear_cookie());
    headers.append(header::SET_COOKIE, auth::clear_admin_cookie());
    response
}

fn page(content: &'static str, mime: &'static str, cache: &'static str) -> Response {
    let mut response = Response::new(Body::from(content));
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    response
}

async fn api_library(State(state): State<Arc<AppState>>, _auth: Authed) -> Response {
    no_store(Json(library_snapshot(&state)).into_response())
}

async fn api_rescan(State(state): State<Arc<AppState>>, _auth: Authed) -> Response {
    match rescan(&state).await {
        Ok(summary) => {
            println!(
                "[scan] {} titres, {} albums en {:.1}s",
                summary.tracks, summary.albums, summary.duration
            );
            no_store(Json(summary).into_response())
        }
        Err(err) => {
            eprintln!("[scan] échec: {err}");
            (StatusCode::INTERNAL_SERVER_ERROR, err).into_response()
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AutotagResponse {
    #[serde(flatten)]
    summary: autotag::AutotagSummary,
    scan: Option<ScanResponse>,
    scan_error: Option<String>,
}

async fn api_autotag(State(state): State<Arc<AppState>>, _auth: Authed) -> Response {
    let Ok(_guard) = state.autotag_lock.try_lock() else {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": "Recherche déjà en cours." })),
        )
            .into_response();
    };
    let tracks = {
        let library = state.library.read().unwrap();
        library.tracks.clone()
    };
    let music_dir = state.music_dir.clone();
    let artist_images_dir = state.artist_images_dir.clone();
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let backup_root = home_dir()
        .join(".local/share/sonora/backups")
        .join(format!("auto-tags-{stamp}"));
    let summary = match tokio::task::spawn_blocking(move || {
        autotag::run(&music_dir, &artist_images_dir, &backup_root, &tracks)
    })
    .await
    {
        Ok(summary) => summary,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Tâche interrompue: {err}") })),
            )
                .into_response();
        }
    };

    let mut scan = None;
    let mut scan_error = None;
    if summary.updated > 0 {
        match rescan(&state).await {
            Ok(res) => {
                println!(
                    "[scan] {} titres, {} albums en {:.1}s",
                    res.tracks, res.albums, res.duration
                );
                scan = Some(res);
            }
            Err(err) => {
                eprintln!("[scan] échec après autotag: {err}");
                scan_error = Some(err);
            }
        }
    }
    no_store(
        Json(AutotagResponse {
            summary,
            scan,
            scan_error,
        })
        .into_response(),
    )
}

async fn api_cover(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    Path(id): Path<String>,
) -> Response {
    cover_response(&state, &id)
}

async fn api_artist_image(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    Path(id): Path<String>,
) -> Response {
    let image = {
        let images = state.artist_images.read().unwrap();
        images.get(&id).map(|c| (c.mime.clone(), c.bytes.clone()))
    };
    let Some((mime, bytes)) = image else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut response = Response::new(Body::from(bytes.as_ref().clone()));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime).unwrap_or_else(|_| HeaderValue::from_static("image/jpeg")),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=3600"),
    );
    response
}

/// Pochette accessible sans session : Discord doit pouvoir la télécharger
/// depuis ses serveurs pour l'afficher dans l'activité Rich Presence.
async fn public_cover(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    cover_response(&state, &id)
}

fn cover_response(state: &AppState, id: &str) -> Response {
    let cover = {
        let covers = state.covers.read().unwrap();
        covers.get(id).map(|c| (c.mime.clone(), c.bytes.clone()))
    };
    let Some((mime, bytes)) = cover else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut response = Response::new(Body::from(bytes.as_ref().clone()));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime).unwrap_or_else(|_| HeaderValue::from_static("image/jpeg")),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=31536000, immutable"),
    );
    response
}

async fn api_health(State(state): State<Arc<AppState>>, _auth: Authed) -> Response {
    let library = state.library.read().unwrap();
    Json(serde_json::json!({
        "ok": true,
        "tracks": library.tracks.len(),
        "albums": library.albums.len(),
        "musicDir": state.music_dir.to_string_lossy(),
    }))
    .into_response()
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn fallback() -> Response {
    (StatusCode::NOT_FOUND, "Not found").into_response()
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn default_music_dir() -> PathBuf {
    let home = home_dir();
    for candidate in ["Musique", "Music", "music"] {
        let path = home.join(candidate);
        if path.is_dir() {
            return path;
        }
    }
    home.join("Musique")
}

fn local_ip() -> Option<IpAddr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    socket.local_addr().ok().map(|addr| addr.ip())
}

fn print_help() {
    println!(
        "Sonora — serveur de musique local

USAGE:
    sonora [OPTIONS]

OPTIONS:
    -m, --music <DIR>      Dossier contenant la musique (défaut: ~/Musique)
    -p, --port <PORT>      Port d'écoute (défaut: 8080)
        --host <ADDR>      Adresse d'écoute (défaut: 0.0.0.0)
        --password <PASS>  Mot de passe d'écoute (défaut: généré dans ~/.config/sonora/password)
        --admin-password <PASS>
                           Mot de passe d'administration (défaut: généré dans ~/.config/sonora/admin-password)
        --no-auth          Désactive les mots de passe (réseau local de confiance uniquement)
        --ffmpeg <PATH>    Binaire ffmpeg pour convertir les imports en MP3 320 kbps
                           (défaut: ffmpeg du PATH, sinon conversion désactivée)
        --data <FILE>      Données partagées favoris + playlists
                           (défaut: ~/.config/sonora/userdata.json)
        --no-watch         Désactive la détection automatique des nouveaux fichiers
    -h, --help             Affiche cette aide"
    );
}

struct Config {
    music_dir: PathBuf,
    port: u16,
    host: String,
    watch: bool,
    password: Option<String>,
    admin_password: Option<String>,
    ffmpeg: Option<PathBuf>,
    data_path: Option<PathBuf>,
    no_auth: bool,
}

fn parse_args() -> Config {
    let mut config = Config {
        music_dir: default_music_dir(),
        port: 8080,
        host: "0.0.0.0".to_string(),
        watch: true,
        password: None,
        admin_password: None,
        ffmpeg: None,
        data_path: None,
        no_auth: false,
    };
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "-m" | "--music" => {
                if let Some(value) = args.next() {
                    config.music_dir = PathBuf::from(value);
                }
            }
            "-p" | "--port" => {
                if let Some(value) = args.next()
                    && let Ok(port) = value.parse()
                {
                    config.port = port;
                }
            }
            "--host" => {
                if let Some(value) = args.next() {
                    config.host = value;
                }
            }
            "--password" => {
                if let Some(value) = args.next() {
                    config.password = Some(value);
                }
            }
            "--admin-password" => {
                if let Some(value) = args.next() {
                    config.admin_password = Some(value);
                }
            }
            "--ffmpeg" => {
                if let Some(value) = args.next() {
                    config.ffmpeg = Some(PathBuf::from(value));
                }
            }
            "--data" => {
                if let Some(value) = args.next() {
                    config.data_path = Some(PathBuf::from(value));
                }
            }
            "--no-auth" => config.no_auth = true,
            "--no-watch" => config.watch = false,
            "-h" | "--help" => {
                print_help();
                std::process::exit(0);
            }
            other => {
                eprintln!("Argument inconnu: {other}");
                print_help();
                std::process::exit(2);
            }
        }
    }
    if let Ok(env_dir) = std::env::var("SONORA_MUSIC")
        && !env_dir.is_empty()
    {
        config.music_dir = PathBuf::from(env_dir);
    }
    if config.ffmpeg.is_none()
        && let Ok(path) = std::env::var("SONORA_FFMPEG")
        && !path.trim().is_empty()
    {
        config.ffmpeg = Some(PathBuf::from(path.trim()));
    }
    if config.data_path.is_none()
        && let Ok(path) = std::env::var("SONORA_DATA")
        && !path.trim().is_empty()
    {
        config.data_path = Some(PathBuf::from(path.trim()));
    }
    config
}

fn default_data_path() -> PathBuf {
    home_dir().join(".config/sonora/userdata.json")
}

fn default_sessions_path() -> PathBuf {
    home_dir().join(".config/sonora/sessions.json")
}

/// Vérifie qu'un binaire ffmpeg est utilisable et renvoie son chemin.
fn resolve_ffmpeg(explicit: Option<PathBuf>) -> Option<PathBuf> {
    let candidates: Vec<PathBuf> = match explicit {
        Some(path) => vec![path],
        None => vec![PathBuf::from("ffmpeg")],
    };
    for candidate in candidates {
        let probe = std::process::Command::new(&candidate)
            .arg("-hide_banner")
            .arg("-version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        if probe.map(|status| status.success()).unwrap_or(false) {
            return Some(candidate);
        }
    }
    None
}

fn password_file() -> PathBuf {
    home_dir().join(".config/sonora/password")
}

fn admin_password_file() -> PathBuf {
    home_dir().join(".config/sonora/admin-password")
}

fn resolve_secret(
    explicit: Option<String>,
    env_var: &str,
    path: &FsPath,
    no_auth: bool,
) -> Option<String> {
    if no_auth {
        return None;
    }
    if let Some(password) = explicit.map(|value| value.trim().to_string())
        && !password.is_empty()
    {
        return Some(password);
    }
    if let Ok(password) = std::env::var(env_var) {
        let password = password.trim().to_string();
        if !password.is_empty() {
            return Some(password);
        }
    }

    if let Ok(password) = std::fs::read_to_string(path) {
        let password = password.trim().to_string();
        if !password.is_empty() {
            return Some(password);
        }
    }

    let password = auth::generate_password();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
        }
    }
    if std::fs::write(path, format!("{password}\n")).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
    }
    Some(password)
}

fn resolve_password(explicit: Option<String>, no_auth: bool) -> Option<String> {
    resolve_secret(explicit, "SONORA_PASSWORD", &password_file(), no_auth)
}

fn resolve_admin_password(explicit: Option<String>, no_auth: bool) -> Option<String> {
    resolve_secret(
        explicit,
        "SONORA_ADMIN_PASSWORD",
        &admin_password_file(),
        no_auth,
    )
}

fn print_banner(
    port: u16,
    music_dir: &FsPath,
    tracks: usize,
    albums: usize,
    password: Option<&str>,
    admin_password: Option<&str>,
    ffmpeg_ready: bool,
) {
    let lan = local_ip();
    let local_url = format!("http://127.0.0.1:{port}");
    let lan_url = lan.map(|ip| format!("http://{ip}:{port}"));

    println!();
    println!("  ♪ Sonora");
    println!("  ─────────────────────────────────────────────");
    println!("  Musique : {}", music_dir.display());
    println!("  Titres  : {tracks}   Albums : {albums}");
    println!(
        "  FFmpeg  : {}",
        if ffmpeg_ready {
            "conversion MP3 320 kbps prête"
        } else {
            "absent — conversion désactivée"
        }
    );
    println!("  Local   : {local_url}");
    if let Some(url) = &lan_url {
        println!("  iPhone  : {url}");
    }
    match password {
        Some(password) => {
            println!("  Écoute  : mot de passe {password}");
            println!("  Admin   : {local_url}/admin");
            match admin_password {
                Some(admin_password) => {
                    println!("  Admin   : mot de passe {admin_password}");
                }
                None => println!("  Admin   : même mot de passe que l'écoute"),
            }
        }
        None => {
            println!("  ⚠ Mots de passe désactivés (--no-auth)");
        }
    }
    println!("  ─────────────────────────────────────────────");
    if tracks == 0 {
        println!("  Ajoute des fichiers audio dans le dossier ci-dessus,");
        println!("  puis clique sur « Actualiser » dans l'application.");
        println!();
    }

    if let Some(url) = lan_url {
        println!("  Scanne ce QR code avec l'iPhone :");
        println!();
        if let Ok(code) = qrcode::QrCode::new(url.as_bytes()) {
            use qrcode::render::unicode;
            let qr = code
                .render::<unicode::Dense1x2>()
                .dark_color(unicode::Dense1x2::Light)
                .light_color(unicode::Dense1x2::Dark)
                .quiet_zone(true)
                .build();
            for line in qr.lines() {
                println!("  {line}");
            }
        }
        println!();
        println!("  (même Wi-Fi que l'iPhone, Safari → Ajouter à l'écran d'accueil)");
        println!("  (hors du Wi-Fi : ./run.sh --tunnel, accès HTTPS gratuit)");
        println!();
    }
}

#[tokio::main]
async fn main() {
    let config = parse_args();
    let music_dir = config.music_dir.canonicalize().unwrap_or_else(|_| {
        let _ = std::fs::create_dir_all(&config.music_dir);
        config.music_dir.clone()
    });
    if !music_dir.is_dir() {
        eprintln!(
            "Le dossier de musique n'existe pas : {}",
            music_dir.display()
        );
        std::process::exit(1);
    }

    println!("[scan] analyse de {}…", music_dir.display());
    let started = std::time::Instant::now();
    let mut scan = library::scan(&music_dir);
    let data_path_preview = config.data_path.clone().unwrap_or_else(default_data_path);
    let artist_images_dir = data_path_preview
        .parent()
        .map(|p| p.join("artist-images"))
        .unwrap_or_else(|| PathBuf::from("artist-images"));
    let artist_images = load_artist_images(&artist_images_dir);
    apply_artist_images(&mut scan.library.artists, &artist_images);
    let fingerprint = library::fingerprint(&music_dir);
    println!(
        "[scan] terminé en {:.1}s — {} titres, {} albums",
        started.elapsed().as_secs_f64(),
        scan.library.tracks.len(),
        scan.library.albums.len()
    );
    if scan.library.scan_errors > 0 {
        println!(
            "[scan] {} fichiers audio n'ont pas pu être lus",
            scan.library.scan_errors
        );
    }

    let password = resolve_password(config.password.clone(), config.no_auth);
    let admin_password = resolve_admin_password(config.admin_password.clone(), config.no_auth);
    let ffmpeg = resolve_ffmpeg(config.ffmpeg.clone());
    let data_path = config.data_path.clone().unwrap_or_else(default_data_path);
    let userdata = userdata::load(&data_path);
    println!(
        "[données] {} favori(s), {} playlist(s) — {}",
        userdata.favorites.len(),
        userdata.playlists.len(),
        data_path.display()
    );
    let state = Arc::new(AppState {
        library: std::sync::RwLock::new(scan.library),
        covers: std::sync::RwLock::new(scan.covers),
        artist_images: std::sync::RwLock::new(artist_images),
        artist_images_dir,
        music_dir: music_dir.clone(),
        scan_lock: Mutex::new(()),
        autotag_lock: Mutex::new(()),
        fingerprint: AtomicU64::new(fingerprint),
        auth: Auth::new(
            password.clone(),
            admin_password.clone(),
            default_sessions_path(),
        ),
        ffmpeg: ffmpeg.clone(),
        userdata: std::sync::RwLock::new(userdata),
        userdata_path: data_path,
        presence: std::sync::RwLock::new(presence::Presence::default()),
    });

    if config.watch {
        let watch_state = Arc::clone(&state);
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(20));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                ticker.tick().await;
                let dir = watch_state.music_dir.clone();
                let fingerprint =
                    match tokio::task::spawn_blocking(move || library::fingerprint(&dir)).await {
                        Ok(value) => value,
                        Err(_) => continue,
                    };
                if fingerprint != watch_state.fingerprint.load(Ordering::Relaxed) {
                    println!("[scan] changement détecté, mise à jour…");
                    match rescan(&watch_state).await {
                        Ok(summary) => println!(
                            "[scan] {} titres, {} albums",
                            summary.tracks, summary.albums
                        ),
                        Err(err) => eprintln!("[scan] échec: {err}"),
                    }
                }
            }
        });
    }

    let app = Router::new()
        .route("/", get(index))
        .route("/assets/styles.css", get(styles))
        .route("/assets/app.js", get(app_js))
        .route("/admin", get(admin_page))
        .route("/assets/admin.css", get(admin_styles))
        .route("/assets/admin.js", get(admin_js))
        .route("/icon.svg", get(icon))
        .route("/manifest.webmanifest", get(manifest))
        .route("/apple-touch-icon.png", get(apple_icon))
        .route("/icon-192.png", get(icon_192))
        .route("/icon-512.png", get(icon_512))
        .route("/sw.js", get(service_worker))
        .route("/api/login", post(api_login))
        .route("/api/admin/login", post(api_admin_login))
        .route("/api/logout", post(api_logout))
        .route("/api/library", get(api_library))
        .route("/api/userdata", get(userdata::get))
        .route(
            "/api/stats",
            get(userdata::get_stats)
                .post(userdata::add_stats)
                .delete(userdata::reset_stats),
        )
        .route(
            "/api/presence",
            get(presence::get)
                .post(presence::set)
                .delete(presence::clear),
        )
        .route("/api/favorites", put(userdata::set_favorites))
        .route("/api/favorites/toggle", post(userdata::toggle_favorite))
        .route("/api/playlists", post(userdata::create_playlist))
        .route(
            "/api/playlists/{id}",
            patch(userdata::update_playlist).delete(userdata::delete_playlist),
        )
        .route(
            "/api/playlists/{id}/toggle",
            post(userdata::toggle_playlist_track),
        )
        .route("/api/rescan", post(api_rescan))
        .route("/api/autotag", post(api_autotag))
        .route("/api/cover/{id}", get(api_cover))
        .route("/api/artist-image/{id}", get(api_artist_image))
        .route("/public/cover/{id}", get(public_cover))
        .route("/api/stream/{id}", get(stream::stream_audio))
        .route("/api/health", get(api_health))
        .route(
            "/api/admin/upload",
            post(admin::upload).layer(DefaultBodyLimit::max(8 * 1024 * 1024 * 1024)),
        )
        .route("/api/admin/delete", post(admin::delete))
        .route("/api/admin/import-url", post(admin::import_url))
        .route("/api/admin/stats", get(admin::stats))
        .fallback(fallback)
        .with_state(Arc::clone(&state));

    let addr: SocketAddr = match format!("{}:{}", config.host, config.port).parse() {
        Ok(addr) => addr,
        Err(_) => {
            eprintln!("Adresse invalide : {}:{}", config.host, config.port);
            std::process::exit(1);
        }
    };

    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => listener,
        Err(err) => {
            eprintln!("Impossible d'écouter sur {addr}: {err}");
            if err.kind() == std::io::ErrorKind::AddrInUse {
                eprintln!(
                    "Le port {} est déjà utilisé. Essaie --port 8081.",
                    config.port
                );
            }
            std::process::exit(1);
        }
    };

    let (tracks, albums) = {
        let library = state.library.read().unwrap();
        (library.tracks.len(), library.albums.len())
    };
    print_banner(
        config.port,
        &music_dir,
        tracks,
        albums,
        password.as_deref(),
        admin_password.as_deref(),
        ffmpeg.is_some(),
    );

    if let Err(err) = axum::serve(listener, app).await {
        eprintln!("Erreur serveur: {err}");
    }
}
