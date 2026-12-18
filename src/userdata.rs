//! Données partagées entre appareils : favoris et playlists.
//!
//! Contrairement aux réglages (stockés dans le navigateur), ces données vivent
//! côté serveur : le PC et l'iPhone voient donc la même chose.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::AppState;
use crate::auth::Authed;

const MAX_FAVORITES: usize = 5000;
const MAX_PLAYLISTS: usize = 300;
const MAX_PLAYLIST_TRACKS: usize = 5000;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct UserData {
    #[serde(default)]
    pub favorites: Vec<String>,
    #[serde(default)]
    pub playlists: Vec<Playlist>,
    #[serde(default)]
    pub stats: ListeningStats,
}

/// Statistiques d'écoute agrégées de tous les appareils.
///
/// Les appareils n'envoient que des deltas (secondes écoutées, titres lancés)
/// que le serveur additionne : deux téléphones qui écoutent en même temps ne
/// s'écrasent jamais.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ListeningStats {
    #[serde(default)]
    pub seconds: f64,
    #[serde(default)]
    pub plays: u64,
    #[serde(default)]
    pub tracks: std::collections::HashMap<String, u64>,
    #[serde(default)]
    pub recent: Vec<String>,
}

const MAX_STAT_TRACKS: usize = 5000;
const MAX_RECENT: usize = 60;
const MAX_SECONDS_PER_BATCH: f64 = 24.0 * 3600.0;
const MAX_PLAYS_PER_BATCH: u64 = 10_000;
const MAX_RECENT_PER_BATCH: usize = 500;

impl ListeningStats {
    fn sanitize(&mut self) {
        if !self.seconds.is_finite() || self.seconds < 0.0 {
            self.seconds = 0.0;
        }
        self.tracks.retain(|id, count| !id.is_empty() && *count > 0);
        if self.tracks.len() > MAX_STAT_TRACKS {
            let mut entries: Vec<(String, u64)> = self.tracks.drain().collect();
            entries.sort_by(|a, b| b.1.cmp(&a.1));
            entries.truncate(MAX_STAT_TRACKS);
            self.tracks = entries.into_iter().collect();
        }
        let mut seen = std::collections::HashSet::new();
        self.recent = std::mem::take(&mut self.recent)
            .into_iter()
            .filter(|id| !id.is_empty() && seen.insert(id.clone()))
            .take(MAX_RECENT)
            .collect();
    }

    /// Additionne un lot de deltas envoyé par un appareil.
    fn merge_delta(&mut self, delta: ListeningStats) {
        if delta.seconds.is_finite() && delta.seconds > 0.0 {
            self.seconds += delta.seconds.min(MAX_SECONDS_PER_BATCH);
        }
        self.plays = self.plays.saturating_add(delta.plays.min(MAX_PLAYS_PER_BATCH));
        for (id, count) in delta.tracks {
            if id.is_empty() || count == 0 {
                continue;
            }
            if !self.tracks.contains_key(&id) && self.tracks.len() >= MAX_STAT_TRACKS {
                continue;
            }
            let entry = self.tracks.entry(id).or_insert(0);
            *entry = entry.saturating_add(count.min(1_000_000));
        }
        // `recent` arrive dans l'ordre chronologique des écoutes : la plus
        // récente est la dernière, on la remonte donc en tête à chaque fois.
        for id in delta.recent.into_iter().take(MAX_RECENT_PER_BATCH) {
            if id.is_empty() {
                continue;
            }
            self.recent.retain(|existing| existing != &id);
            self.recent.insert(0, id);
        }
        self.recent.truncate(MAX_RECENT);
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub track_ids: Vec<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Deserialize)]
pub struct ToggleFavorite {
    id: String,
    #[serde(default)]
    favorite: bool,
}

#[derive(Deserialize)]
pub struct SetFavorites {
    #[serde(default)]
    ids: Vec<String>,
}

#[derive(Deserialize)]
pub struct PlaylistInput {
    name: String,
    #[serde(default)]
    description: String,
}

#[derive(Deserialize)]
pub struct PlaylistPatch {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    track_ids: Option<Vec<String>>,
}

#[derive(Deserialize)]
pub struct TrackRequest {
    id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistResponse {
    pub id: String,
    pub name: String,
    pub description: String,
    pub track_ids: Vec<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

impl From<Playlist> for PlaylistResponse {
    fn from(value: Playlist) -> Self {
        Self {
            id: value.id,
            name: value.name,
            description: value.description,
            track_ids: value.track_ids,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0)
}

fn clean_text(value: &str, max: usize) -> String {
    value
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect::<String>()
}

fn dedupe(ids: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    ids.into_iter()
        .filter(|id| !id.is_empty() && seen.insert(id.clone()))
        .take(MAX_PLAYLIST_TRACKS)
        .collect()
}

fn new_id(prefix: &str) -> String {
    let mut bytes = [0u8; 8];
    rand::rng().fill_bytes(&mut bytes);
    format!(
        "{prefix}{}",
        bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}

pub fn load(path: &Path) -> UserData {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return UserData::default();
    };
    let Ok(mut data) = serde_json::from_str::<UserData>(&raw) else {
        eprintln!(
            "[données] fichier illisible, il sera recréé : {}",
            path.display()
        );
        return UserData::default();
    };
    data.favorites = dedupe(data.favorites);
    data.playlists.truncate(MAX_PLAYLISTS);
    for playlist in &mut data.playlists {
        playlist.name = clean_text(&playlist.name, 80);
        playlist.description = clean_text(&playlist.description, 300);
        playlist.track_ids = dedupe(std::mem::take(&mut playlist.track_ids));
    }
    data.stats.sanitize();
    data
}

fn persist(path: &Path, data: &UserData) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|err| format!("dossier de données impossible à créer : {err}"))?;
    }
    let tmp = {
        let mut value = PathBuf::from(path);
        value.set_extension(format!("tmp{}", std::process::id()));
        value
    };
    let payload = serde_json::to_vec_pretty(data)
        .map_err(|err| format!("sérialisation impossible : {err}"))?;
    std::fs::write(&tmp, payload).map_err(|err| format!("écriture impossible : {err}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, path).map_err(|err| format!("enregistrement impossible : {err}"))?;
    Ok(())
}

fn save(state: &AppState, data: &UserData) -> Result<(), String> {
    persist(&state.userdata_path, data)
}

fn error(message: impl Into<String>) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": message.into() })),
    )
        .into_response()
}

pub async fn get(State(state): State<Arc<AppState>>, _auth: Authed) -> Response {
    let data = state.userdata.read().unwrap().clone();
    Json(data).into_response()
}

pub async fn get_stats(State(state): State<Arc<AppState>>, _auth: Authed) -> Response {
    let stats = state.userdata.read().unwrap().stats.clone();
    Json(json!({ "stats": stats })).into_response()
}

pub async fn add_stats(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    Json(delta): Json<ListeningStats>,
) -> Response {
    let mut data = state.userdata.write().unwrap();
    data.stats.merge_delta(delta);
    if let Err(err) = save(&state, &data) {
        return error(err);
    }
    Json(json!({ "stats": data.stats })).into_response()
}

pub async fn reset_stats(State(state): State<Arc<AppState>>, _auth: Authed) -> Response {
    let mut data = state.userdata.write().unwrap();
    data.stats = ListeningStats::default();
    if let Err(err) = save(&state, &data) {
        return error(err);
    }
    Json(json!({ "stats": data.stats })).into_response()
}

pub async fn toggle_favorite(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    Json(request): Json<ToggleFavorite>,
) -> Response {
    let id = request.id.trim().to_string();
    if id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Identifiant de titre manquant" })),
        )
            .into_response();
    }

    let mut data = state.userdata.write().unwrap();
    if request.favorite {
        if !data.favorites.iter().any(|existing| existing == &id) {
            data.favorites.push(id);
        }
        data.favorites.truncate(MAX_FAVORITES);
    } else {
        data.favorites.retain(|existing| existing != &id);
    }
    if let Err(err) = save(&state, &data) {
        return error(err);
    }
    Json(json!({ "favorites": data.favorites })).into_response()
}

pub async fn set_favorites(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    Json(request): Json<SetFavorites>,
) -> Response {
    let mut data = state.userdata.write().unwrap();
    data.favorites = dedupe(request.ids);
    if let Err(err) = save(&state, &data) {
        return error(err);
    }
    Json(json!({ "favorites": data.favorites })).into_response()
}

pub async fn create_playlist(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    Json(request): Json<PlaylistInput>,
) -> Response {
    let name = clean_text(&request.name, 80);
    if name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Donne un nom à la playlist" })),
        )
            .into_response();
    }
    let description = clean_text(&request.description, 300);

    let mut data = state.userdata.write().unwrap();
    if data.playlists.len() >= MAX_PLAYLISTS {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Trop de playlists (300 maximum)" })),
        )
            .into_response();
    }
    let timestamp = now();
    let playlist = Playlist {
        id: new_id("pl_"),
        name,
        description,
        track_ids: Vec::new(),
        created_at: timestamp,
        updated_at: timestamp,
    };
    data.playlists.insert(0, playlist.clone());
    if let Err(err) = save(&state, &data) {
        return error(err);
    }
    Json(PlaylistResponse::from(playlist)).into_response()
}

pub async fn update_playlist(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    AxumPath(id): AxumPath<String>,
    Json(request): Json<PlaylistPatch>,
) -> Response {
    let mut data = state.userdata.write().unwrap();
    let Some(index) = data.playlists.iter().position(|item| item.id == id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Playlist introuvable" })),
        )
            .into_response();
    };

    if let Some(name) = request.name {
        let name = clean_text(&name, 80);
        if name.is_empty() {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Le nom ne peut pas être vide" })),
            )
                .into_response();
        }
        data.playlists[index].name = name;
    }
    if let Some(description) = request.description {
        data.playlists[index].description = clean_text(&description, 300);
    }
    if let Some(tracks) = request.track_ids {
        data.playlists[index].track_ids = dedupe(tracks);
    }
    data.playlists[index].updated_at = now();
    let playlist = data.playlists[index].clone();
    if let Err(err) = save(&state, &data) {
        return error(err);
    }
    Json(PlaylistResponse::from(playlist)).into_response()
}

pub async fn delete_playlist(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let mut data = state.userdata.write().unwrap();
    let before = data.playlists.len();
    data.playlists.retain(|item| item.id != id);
    if data.playlists.len() == before {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Playlist introuvable" })),
        )
            .into_response();
    }
    if let Err(err) = save(&state, &data) {
        return error(err);
    }
    Json(json!({ "deleted": true })).into_response()
}

/// Ajoute ou retire un titre d'une playlist sans renvoyer toute la liste.
pub async fn toggle_playlist_track(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    AxumPath(id): AxumPath<String>,
    Json(request): Json<TrackRequest>,
) -> Response {
    let track_id = request.id.trim().to_string();
    if track_id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Identifiant de titre manquant" })),
        )
            .into_response();
    }
    let mut data = state.userdata.write().unwrap();
    let Some(index) = data.playlists.iter().position(|item| item.id == id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Playlist introuvable" })),
        )
            .into_response();
    };
    let playlist = &mut data.playlists[index];
    if playlist
        .track_ids
        .iter()
        .any(|existing| existing == &track_id)
    {
        playlist.track_ids.retain(|existing| existing != &track_id);
    } else if playlist.track_ids.len() < MAX_PLAYLIST_TRACKS {
        playlist.track_ids.push(track_id);
    }
    playlist.updated_at = now();
    let playlist = playlist.clone();
    if let Err(err) = save(&state, &data) {
        return error(err);
    }
    Json(PlaylistResponse::from(playlist)).into_response()
}
