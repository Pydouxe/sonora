//! Mots de passe et sessions pour l'accès local, distant et l'administration.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use axum::extract::FromRequestParts;
use axum::http::header::COOKIE;
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::AppState;

pub const COOKIE_NAME: &str = "sonora_session";
pub const ADMIN_COOKIE_NAME: &str = "sonora_admin";
// Une session doit survivre aux redemarrages du serveur et rester valide
// tres longtemps : un appareil qui a entre le mot de passe une fois ne doit
// plus jamais le redemander.
const SESSION_SECONDS: u64 = 10 * 365 * 24 * 3600;

/// Vérifie les mots de passe et garde les sessions ouvertes en mémoire.
///
/// Deux niveaux : `password` pour écouter, `admin_password` pour administrer.
/// Si aucun mot de passe d'administration n'est défini, le mot de passe
/// principal donne aussi accès à l'administration.
pub struct Auth {
    password: Option<String>,
    admin_password: Option<String>,
    sessions: RwLock<HashSet<String>>,
    admin_sessions: RwLock<HashSet<String>>,
    failures: Mutex<(u32, Instant)>,
    store_path: PathBuf,
}

#[derive(Default, Serialize, Deserialize)]
struct SessionStore {
    #[serde(default)]
    sessions: Vec<String>,
    #[serde(default)]
    admin_sessions: Vec<String>,
}

impl Auth {
    pub fn new(
        password: Option<String>,
        admin_password: Option<String>,
        store_path: PathBuf,
    ) -> Self {
        let store = load_sessions(&store_path);
        let auth = Self {
            password,
            admin_password,
            sessions: RwLock::new(store.sessions.into_iter().collect()),
            admin_sessions: RwLock::new(store.admin_sessions.into_iter().collect()),
            failures: Mutex::new((0, Instant::now())),
            store_path,
        };
        if auth.required() {
            let known = auth.sessions.read().unwrap().len();
            if known > 0 {
                println!(
                    "[auth] {known} session(s) restauree(s) : les appareils deja connectes restent connectes."
                );
            }
        }
        auth
    }

    /// Ecrit les sessions sur disque pour qu'elles survivent a un redemarrage.
    fn persist(&self) {
        let store = SessionStore {
            sessions: self.sessions.read().unwrap().iter().cloned().collect(),
            admin_sessions: self
                .admin_sessions
                .read()
                .unwrap()
                .iter()
                .cloned()
                .collect(),
        };
        if let Ok(text) = serde_json::to_vec_pretty(&store) {
            save_sessions(&self.store_path, &text);
        }
    }

    pub fn required(&self) -> bool {
        self.password.is_some()
    }

    /// Vrai si l'administration a un mot de passe distinct.
    pub fn admin_required(&self) -> bool {
        self.required() && self.admin_password.is_some()
    }

    pub fn check_password(&self, candidate: &str) -> bool {
        let Some(expected) = &self.password else {
            return true;
        };
        constant_eq(expected.as_bytes(), candidate.as_bytes())
    }

    pub fn check_admin_password(&self, candidate: &str) -> bool {
        match &self.admin_password {
            Some(expected) => constant_eq(expected.as_bytes(), candidate.as_bytes()),
            None => self.check_password(candidate),
        }
    }

    /// Enregistre un échec et renvoie le délai à appliquer avant de répondre.
    pub fn register_failure(&self) -> Duration {
        let mut failures = self.failures.lock().unwrap();
        if failures.1.elapsed() > Duration::from_secs(60) {
            *failures = (0, Instant::now());
        }
        failures.0 = failures.0.saturating_add(1);
        Duration::from_millis((250 * failures.0 as u64).min(2000))
    }

    pub fn clear_failures(&self) {
        *self.failures.lock().unwrap() = (0, Instant::now());
    }

    pub fn create_session(&self) -> String {
        let token = random_token();
        self.sessions.write().unwrap().insert(token.clone());
        self.persist();
        token
    }

    pub fn destroy_session(&self, token: &str) {
        self.sessions.write().unwrap().remove(token);
        self.persist();
    }

    pub fn create_admin_session(&self) -> String {
        let token = random_token();
        self.admin_sessions.write().unwrap().insert(token.clone());
        self.persist();
        token
    }

    pub fn destroy_admin_session(&self, token: &str) {
        self.admin_sessions.write().unwrap().remove(token);
        self.persist();
    }

    pub fn authenticated(&self, headers: &HeaderMap) -> bool {
        if !self.required() {
            return true;
        }
        let Some(token) = cookie_token(headers, COOKIE_NAME) else {
            return false;
        };
        self.sessions.read().unwrap().contains(&token)
    }

    /// Session d'administration. Retombe sur la session normale quand il
    /// n'existe pas de mot de passe admin séparé.
    pub fn admin_authenticated(&self, headers: &HeaderMap) -> bool {
        if !self.required() {
            return true;
        }
        if !self.admin_required() {
            return self.authenticated(headers);
        }
        let Some(token) = cookie_token(headers, ADMIN_COOKIE_NAME) else {
            return false;
        };
        self.admin_sessions.read().unwrap().contains(&token)
    }
}

fn load_sessions(path: &Path) -> SessionStore {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => SessionStore::default(),
    }
}

fn save_sessions(path: &Path, bytes: &[u8]) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, bytes).is_err() {
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    let _ = fs::rename(&tmp, path);
}

fn random_token() -> String {
    let mut token = [0u8; 32];
    rand::rng().fill_bytes(&mut token);
    token.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn cookie_token(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|part| part.trim().split_once('='))
        .find(|(cookie, _)| *cookie == name)
        .map(|(_, value)| value.to_string())
}

pub fn session_cookie(token: &str) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_SECONDS}"
    ))
    .expect("cookie valide")
}

pub fn admin_cookie(token: &str) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{ADMIN_COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_SECONDS}"
    ))
    .expect("cookie valide")
}

pub fn clear_cookie() -> HeaderValue {
    HeaderValue::from_static("sonora_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")
}

pub fn clear_admin_cookie() -> HeaderValue {
    HeaderValue::from_static("sonora_admin=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")
}

fn unauthorized(message: &'static str) -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [("cache-control", "no-store")],
        axum::Json(json!({ "error": message })),
    )
        .into_response()
}

/// Extracteur : toute route qui l'utilise exige une session valide.
pub struct Authed;

impl FromRequestParts<Arc<AppState>> for Authed {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> Result<Self, Self::Rejection> {
        if state.auth.authenticated(&parts.headers) {
            Ok(Authed)
        } else {
            Err(unauthorized("Authentification requise"))
        }
    }
}

/// Extracteur réservé à l'administration : exige la session admin.
pub struct AdminAuthed;

impl FromRequestParts<Arc<AppState>> for AdminAuthed {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> Result<Self, Self::Rejection> {
        if state.auth.admin_authenticated(&parts.headers) {
            Ok(AdminAuthed)
        } else {
            Err(unauthorized("Mot de passe d'administration requis"))
        }
    }
}

pub fn generate_password() -> String {
    const ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut rng = rand::rng();
    (0..12)
        .map(|_| ALPHABET[(rng.next_u32() as usize) % ALPHABET.len()] as char)
        .collect()
}
