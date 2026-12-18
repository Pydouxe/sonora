//! Panneau d'administration : envoi de fichiers, suppression et statistiques.

use std::net::{IpAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Multipart, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::auth::AdminAuthed;
use crate::library::AUDIO_EXTENSIONS;
use crate::{AppState, ScanResponse, rescan};

const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResult {
    name: String,
    status: &'static str,
    message: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadResponse {
    saved: usize,
    failed: usize,
    files: Vec<FileResult>,
    scan: Option<ScanResponse>,
    scan_error: Option<String>,
}

#[derive(Deserialize)]
pub struct DeleteRequest {
    id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsResponse {
    tracks: usize,
    albums: usize,
    artists: usize,
    total_bytes: u64,
    music_dir: String,
    scanned_at: String,
    scan_errors: usize,
    ffmpeg: bool,
}

pub async fn stats(State(state): State<Arc<AppState>>, _auth: AdminAuthed) -> Response {
    let library = state.library.read().unwrap();
    let total_bytes = library.tracks.iter().map(|track| track.size).sum();
    Json(StatsResponse {
        tracks: library.tracks.len(),
        albums: library.albums.len(),
        artists: library.artists.len(),
        total_bytes,
        music_dir: state.music_dir.to_string_lossy().to_string(),
        scanned_at: library.scanned_at.clone(),
        scan_errors: library.scan_errors,
        ffmpeg: state.ffmpeg.is_some(),
    })
    .into_response()
}
/// Nettoie un nom de fichier ou de dossier : pas de traversée, pas de caractères de contrôle.
fn sanitize_segment(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| match c {
            '/' | '\\' => '-',
            ':' => '-',
            _ => c,
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return None;
    }
    let limited: String = cleaned.chars().take(120).collect();
    if limited.trim().is_empty() {
        None
    } else {
        Some(limited)
    }
}

fn sanitize_relative_path(raw: &str) -> PathBuf {
    let mut path = PathBuf::new();
    for segment in raw.split(['/', '\\']) {
        if let Some(segment) = sanitize_segment(segment) {
            path.push(segment);
        }
    }
    path
}

fn audio_extension(name: &str) -> Option<String> {
    let ext = Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())?;
    AUDIO_EXTENSIONS.contains(&ext.as_str()).then_some(ext)
}

fn split_name(name: &str) -> (String, String) {
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("piste")
        .to_string();
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_string();
    (stem, ext)
}

fn unique_target(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = split_name(name);
    for index in 1..10_000 {
        let candidate = if ext.is_empty() {
            dir.join(format!("{stem} ({index})"))
        } else {
            dir.join(format!("{stem} ({index}).{ext}"))
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(name)
}

/// Convertit un fichier audio en MP3 320 kbps en conservant les tags et la pochette.
async fn transcode_mp3(ffmpeg: &Path, input: &Path, output: &Path) -> Result<(), String> {
    let with_cover = [
        "-map",
        "0:a:0",
        "-map",
        "0:v?",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "320k",
        "-c:v",
        "copy",
        "-id3v2_version",
        "3",
        "-write_id3v1",
        "0",
        "-f",
        "mp3",
    ];
    let without_cover = [
        "-map",
        "0:a:0",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "320k",
        "-id3v2_version",
        "3",
        "-write_id3v1",
        "0",
        "-f",
        "mp3",
    ];

    let mut last_error = String::new();
    for args in [&with_cover[..], &without_cover[..]] {
        let result = Command::new(ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
            .arg(input)
            .args(args)
            .arg(output)
            .output()
            .await
            .map_err(|err| format!("ffmpeg introuvable : {err}"))?;
        if result.status.success() {
            if tokio::fs::metadata(output)
                .await
                .map(|meta| meta.len() > 0)
                .unwrap_or(false)
            {
                return Ok(());
            }
            last_error = "fichier MP3 vide".to_string();
        } else {
            last_error = String::from_utf8_lossy(&result.stderr)
                .lines()
                .rev()
                .take(3)
                .collect::<Vec<_>>()
                .join(" ")
                .trim()
                .to_string();
            if last_error.is_empty() {
                last_error = format!("ffmpeg a échoué ({})", result.status);
            }
        }
        let _ = tokio::fs::remove_file(output).await;
    }
    Err(last_error)
}

#[derive(Deserialize)]
pub struct ImportUrlRequest {
    url: String,
    #[serde(default)]
    convert: bool,
    #[serde(default)]
    folder: Option<String>,
}

fn extract_host(url: &str) -> Option<(String, u16)> {
    let (scheme, rest) = url.split_once("://")?;
    let port = if scheme.eq_ignore_ascii_case("https") {
        443
    } else {
        80
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next()?;
    if authority.is_empty() {
        return None;
    }
    if let Some(stripped) = authority.strip_prefix('[') {
        let (host, tail) = stripped.split_once(']')?;
        let port = tail
            .strip_prefix(':')
            .and_then(|value| value.parse().ok())
            .unwrap_or(port);
        return Some((host.to_string(), port));
    }
    match authority.rsplit_once(':') {
        Some((host, value)) if value.chars().all(|c| c.is_ascii_digit()) => {
            Some((host.to_string(), value.parse().ok()?))
        }
        _ => Some((authority.to_string(), port)),
    }
}

fn ip_is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
                || octets[0] == 0
                || (octets[0] == 100 && (64..128).contains(&octets[1]))
                || (octets[0] == 198 && (18..20).contains(&octets[1])))
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return ip_is_public(IpAddr::V4(mapped));
            }
            let segments = v6.segments();
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (segments[0] & 0xffc0) == 0xfe80
                || (segments[0] & 0xfe00) == 0xfc00)
        }
    }
}

const BLOCKED_HOSTS: [&str; 8] = [
    "youtube.com",
    "youtu.be",
    "music.youtube.com",
    "spotify.com",
    "open.spotify.com",
    "soundcloud.com",
    "soundcloud.app.goo.gl",
    "tiktok.com",
];

fn blocked_host_reason(host: &str) -> Option<&'static str> {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".local") || host.ends_with(".internal") {
        return Some("les adresses locales ne sont pas autorisées");
    }
    for blocked in BLOCKED_HOSTS {
        if host == blocked || host.ends_with(&format!(".{blocked}")) {
            return Some(
                "les liens Spotify, YouTube, SoundCloud et TikTok ne sont pas pris en charge :                  Spotify est protégé par DRM et ces plateformes interdisent le téléchargement.                  Utilise un fichier ou un lien direct vers un audio (.mp3, .flac…).",
            );
        }
    }
    None
}

fn url_file_name(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    let raw = path.rsplit('/').next().unwrap_or("").trim();
    if raw.is_empty() {
        return None;
    }
    let decoded = percent_decode(raw);
    audio_extension(&decoded).map(|_| decoded)
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%'
            && index + 2 < bytes.len()
            && let Ok(byte) = u8::from_str_radix(&value[index + 1..index + 3], 16)
        {
            out.push(byte);
            index += 3;
            continue;
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Vérifie rapidement qu'un fichier importé contient bien une piste audio lisible.
async fn probe_audio(path: &Path) -> Result<(), String> {
    let result = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "csv=p=0",
        ])
        .arg(path)
        .output()
        .await;
    match result {
        Ok(output) => {
            if output.status.success() && !output.stdout.trim_ascii().is_empty() {
                Ok(())
            } else {
                let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
                Err(if detail.is_empty() {
                    "le fichier ne contient pas de piste audio".to_string()
                } else {
                    detail
                })
            }
        }
        // ffprobe absent : on laisse le scanner de bibliothèque décider.
        Err(_) => Ok(()),
    }
}

/// Importe un lien direct vers un fichier audio (pas de plateforme de streaming).
pub async fn import_url(
    State(state): State<Arc<AppState>>,
    _auth: AdminAuthed,
    Json(request): Json<ImportUrlRequest>,
) -> Response {
    let url = request.url.trim().to_string();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Le lien doit commencer par http:// ou https://" })),
        )
            .into_response();
    }

    let Some((host, port)) = extract_host(&url) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Lien invalide" })),
        )
            .into_response();
    };
    if let Some(reason) = blocked_host_reason(&host) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": reason }))).into_response();
    }

    let lookup_host = host.clone();
    let public = tokio::task::spawn_blocking(move || {
        let Ok(mut addrs) = (lookup_host.as_str(), port).to_socket_addrs() else {
            return false;
        };
        let mut any = false;
        for addr in addrs.by_ref() {
            any = true;
            if !ip_is_public(addr.ip()) {
                return false;
            }
        }
        any
    })
    .await
    .unwrap_or(false);
    if !public {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Ce lien pointe vers une adresse locale ou privée" })),
        )
            .into_response();
    }

    let Some(file_name) = url_file_name(&url) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": "Impossible de déduire un nom de fichier audio depuis ce lien (extension .mp3, .flac, .m4a… requise)"
            })),
        )
            .into_response();
    };
    let Some(clean_name) = sanitize_segment(&file_name) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Nom de fichier invalide" })),
        )
            .into_response();
    };
    let Some(ext) = audio_extension(&clean_name) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Format audio non reconnu" })),
        )
            .into_response();
    };

    let dir = state.music_dir.join(sanitize_relative_path(
        request.folder.as_deref().unwrap_or_default(),
    ));
    if let Err(err) = tokio::fs::create_dir_all(&dir).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Dossier impossible à créer : {err}") })),
        )
            .into_response();
    }

    let mut random = [0u8; 8];
    rand::rng().fill_bytes(&mut random);
    let suffix = random
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let temp = dir.join(format!(".sonora-url-{suffix}.part"));

    let result = Command::new("curl")
        .args([
            "-L",
            "--fail",
            "--silent",
            "--show-error",
            "--max-time",
            "900",
            "--max-redirs",
            "4",
            "--max-filesize",
            "2147483648",
            "--proto",
            "=http,https",
            "--proto-redir",
            "=http,https",
            "-o",
        ])
        .arg(&temp)
        .arg(&url)
        .output()
        .await;

    let output = match result {
        Ok(output) => output,
        Err(err) => {
            let _ = tokio::fs::remove_file(&temp).await;
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("curl introuvable : {err}") })),
            )
                .into_response();
        }
    };
    if !output.status.success() {
        let _ = tokio::fs::remove_file(&temp).await;
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "error": format!(
                    "Téléchargement impossible : {}",
                    if stderr.is_empty() {
                        output.status.to_string()
                    } else {
                        stderr
                    }
                )
            })),
        )
            .into_response();
    }

    let size = tokio::fs::metadata(&temp)
        .await
        .map(|meta| meta.len())
        .unwrap_or(0);
    if size == 0 {
        let _ = tokio::fs::remove_file(&temp).await;
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Le lien a renvoyé un fichier vide" })),
        )
            .into_response();
    }
    if size > 2 * 1024 * 1024 * 1024 {
        let _ = tokio::fs::remove_file(&temp).await;
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Fichier trop volumineux (max 2 Go)" })),
        )
            .into_response();
    }

    if let Err(err) = probe_audio(&temp).await {
        let _ = tokio::fs::remove_file(&temp).await;
        return (
            StatusCode::BAD_REQUEST,
            Json(
                json!({ "error": format!("Le lien ne pointe pas vers un audio lisible : {err}") }),
            ),
        )
            .into_response();
    }

    let mut source = temp.clone();
    let mut target = unique_target(&dir, &clean_name);
    let mut message: Option<String> = None;

    if request.convert && ext != "mp3" {
        match &state.ffmpeg {
            Some(ffmpeg) => {
                let mp3_temp = dir.join(format!(".sonora-mp3-{suffix}.part"));
                match transcode_mp3(ffmpeg, &temp, &mp3_temp).await {
                    Ok(()) => {
                        let _ = tokio::fs::remove_file(&temp).await;
                        let stem = Path::new(&clean_name)
                            .file_stem()
                            .and_then(|value| value.to_str())
                            .unwrap_or("import");
                        target = unique_target(&dir, &format!("{stem}.mp3"));
                        source = mp3_temp;
                        message = Some("converti en MP3 320 kbps".into());
                    }
                    Err(err) => {
                        let _ = tokio::fs::remove_file(&mp3_temp).await;
                        message =
                            Some(format!("conversion impossible ({err}) — original conservé"));
                    }
                }
            }
            None => message = Some("FFmpeg absent — original conservé".into()),
        }
    }

    let final_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(&clean_name)
        .to_string();
    match tokio::fs::rename(&source, &target).await {
        Ok(()) => {
            let (scan, scan_error) = match rescan(&state).await {
                Ok(summary) => (Some(summary), None),
                Err(err) => (None, Some(err)),
            };
            Json(UploadResponse {
                saved: 1,
                failed: 0,
                files: vec![FileResult {
                    name: final_name,
                    status: "ok",
                    message,
                }],
                scan,
                scan_error,
            })
            .into_response()
        }
        Err(err) => {
            let _ = tokio::fs::remove_file(&source).await;
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Enregistrement impossible : {err}") })),
            )
                .into_response()
        }
    }
}

pub async fn upload(
    State(state): State<Arc<AppState>>,
    _auth: AdminAuthed,
    mut multipart: Multipart,
) -> Response {
    let mut folder = PathBuf::new();
    let mut pending_path: Option<String> = None;
    let mut convert = false;
    let mut files = Vec::new();
    let mut saved = 0usize;
    let mut failed = 0usize;

    loop {
        let field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(err) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": format!("Envoi interrompu : {err}") })),
                )
                    .into_response();
            }
        };

        let name = field.name().unwrap_or_default().to_string();
        match name.as_str() {
            "folder" => {
                folder = sanitize_relative_path(&field.text().await.unwrap_or_default());
            }
            "paths" => {
                pending_path = Some(field.text().await.unwrap_or_default());
            }
            "convert" => {
                let value = field.text().await.unwrap_or_default();
                convert = matches!(value.trim(), "1" | "true" | "on" | "yes");
            }
            "file" => {
                let original = field
                    .file_name()
                    .map(str::to_string)
                    .filter(|name| !name.trim().is_empty())
                    .unwrap_or_else(|| "piste".to_string());

                let relative = match pending_path.take().filter(|path| !path.trim().is_empty()) {
                    Some(path) => sanitize_relative_path(&path),
                    None => folder.join(&original),
                };
                let file_name = relative
                    .file_name()
                    .and_then(|name| name.to_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| original.clone());

                let Some(ext) = audio_extension(&file_name) else {
                    files.push(FileResult {
                        name: file_name,
                        status: "ignored",
                        message: Some("format audio non reconnu".into()),
                    });
                    failed += 1;
                    continue;
                };

                let Some(clean_name) = sanitize_segment(&file_name) else {
                    files.push(FileResult {
                        name: file_name,
                        status: "error",
                        message: Some("nom de fichier invalide".into()),
                    });
                    failed += 1;
                    continue;
                };

                let parent = relative.parent().unwrap_or(Path::new(""));
                let dir = state.music_dir.join(parent);
                if let Err(err) = tokio::fs::create_dir_all(&dir).await {
                    files.push(FileResult {
                        name: clean_name,
                        status: "error",
                        message: Some(format!("dossier impossible à créer : {err}")),
                    });
                    failed += 1;
                    continue;
                }

                let target = unique_target(&dir, &clean_name);
                let mut random = [0u8; 8];
                rand::rng().fill_bytes(&mut random);
                let temp = dir.join(format!(
                    ".sonora-{}.part",
                    random
                        .iter()
                        .map(|b| format!("{b:02x}"))
                        .collect::<String>()
                ));

                let mut output = match tokio::fs::File::create(&temp).await {
                    Ok(file) => file,
                    Err(err) => {
                        files.push(FileResult {
                            name: clean_name,
                            status: "error",
                            message: Some(format!("écriture impossible : {err}")),
                        });
                        failed += 1;
                        continue;
                    }
                };

                let mut field = field;
                let mut written = 0u64;
                let mut write_error = None;
                loop {
                    match field.chunk().await {
                        Ok(Some(chunk)) => {
                            written += chunk.len() as u64;
                            if written > MAX_FILE_BYTES {
                                write_error =
                                    Some("fichier trop volumineux (max 4 Go)".to_string());
                                break;
                            }
                            if let Err(err) = output.write_all(&chunk).await {
                                write_error = Some(format!("écriture impossible : {err}"));
                                break;
                            }
                        }
                        Ok(None) => break,
                        Err(err) => {
                            write_error = Some(format!("transfert interrompu : {err}"));
                            break;
                        }
                    }
                }
                let _ = output.flush().await;
                drop(output);

                if let Some(message) = write_error {
                    let _ = tokio::fs::remove_file(&temp).await;
                    files.push(FileResult {
                        name: clean_name,
                        status: "error",
                        message: Some(message),
                    });
                    failed += 1;
                    continue;
                }

                if written == 0 {
                    let _ = tokio::fs::remove_file(&temp).await;
                    files.push(FileResult {
                        name: clean_name,
                        status: "error",
                        message: Some("fichier vide".into()),
                    });
                    failed += 1;
                    continue;
                }

                let mut source = temp.clone();
                let mut target = target;
                let mut message: Option<String> = None;

                if convert && ext != "mp3" {
                    match &state.ffmpeg {
                        Some(ffmpeg) => {
                            let mut random = [0u8; 6];
                            rand::rng().fill_bytes(&mut random);
                            let mp3_temp = dir.join(format!(
                                ".sonora-mp3-{}.part",
                                random
                                    .iter()
                                    .map(|b| format!("{b:02x}"))
                                    .collect::<String>()
                            ));
                            match transcode_mp3(ffmpeg, &temp, &mp3_temp).await {
                                Ok(()) => {
                                    let _ = tokio::fs::remove_file(&temp).await;
                                    let stem = Path::new(&clean_name)
                                        .file_stem()
                                        .and_then(|value| value.to_str())
                                        .unwrap_or("piste");
                                    target = unique_target(&dir, &format!("{stem}.mp3"));
                                    source = mp3_temp;
                                    message = Some("converti en MP3 320 kbps".into());
                                }
                                Err(err) => {
                                    let _ = tokio::fs::remove_file(&mp3_temp).await;
                                    message = Some(format!(
                                        "conversion impossible ({err}) — original conservé"
                                    ));
                                }
                            }
                        }
                        None => {
                            message = Some("FFmpeg absent — original conservé".into());
                        }
                    }
                }

                let final_name = target
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or(&clean_name)
                    .to_string();
                match tokio::fs::rename(&source, &target).await {
                    Ok(()) => {
                        files.push(FileResult {
                            name: final_name,
                            status: "ok",
                            message,
                        });
                        saved += 1;
                    }
                    Err(err) => {
                        let _ = tokio::fs::remove_file(&source).await;
                        files.push(FileResult {
                            name: clean_name,
                            status: "error",
                            message: Some(format!("enregistrement impossible : {err}")),
                        });
                        failed += 1;
                    }
                }
            }
            _ => {
                let _ = field.bytes().await;
            }
        }
    }

    let (scan, scan_error) = if saved > 0 {
        match rescan(&state).await {
            Ok(summary) => (Some(summary), None),
            Err(err) => (None, Some(err)),
        }
    } else {
        (None, None)
    };

    Json(UploadResponse {
        saved,
        failed,
        files,
        scan,
        scan_error,
    })
    .into_response()
}

pub async fn delete(
    State(state): State<Arc<AppState>>,
    _auth: AdminAuthed,
    Json(request): Json<DeleteRequest>,
) -> Response {
    let path = {
        let library = state.library.read().unwrap();
        library.track(&request.id).map(|track| track.path.clone())
    };
    let Some(path) = path else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Piste introuvable" })),
        )
            .into_response();
    };

    let root = match tokio::fs::canonicalize(&state.music_dir).await {
        Ok(root) => root,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Dossier musique introuvable : {err}") })),
            )
                .into_response();
        }
    };
    let canonical = match tokio::fs::canonicalize(&path).await {
        Ok(canonical) => canonical,
        Err(err) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": format!("Fichier introuvable : {err}") })),
            )
                .into_response();
        }
    };
    if !canonical.starts_with(&root) || canonical == root {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Chemin hors du dossier musique" })),
        )
            .into_response();
    }

    if let Err(err) = tokio::fs::remove_file(&canonical).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Suppression impossible : {err}") })),
        )
            .into_response();
    }

    // Retire les dossiers devenus vides, sans jamais remonter au-dessus de la racine.
    let mut parent = canonical.parent().map(Path::to_path_buf);
    while let Some(dir) = parent {
        if dir == root || !dir.starts_with(&root) {
            break;
        }
        match tokio::fs::remove_dir(&dir).await {
            Ok(()) => parent = dir.parent().map(Path::to_path_buf),
            Err(_) => break,
        }
    }

    match rescan(&state).await {
        Ok(summary) => Json(json!({ "deleted": true, "scan": summary })).into_response(),
        Err(err) => Json(json!({
            "deleted": true,
            "scanError": err,
        }))
        .into_response(),
    }
}
