//! État « en cours de lecture » partagé avec le bureau (Discord Rich Presence).
//!
//! Le navigateur pousse régulièrement le morceau courant ; l'application de
//! bureau lit cet état et l'affiche dans Discord. Rien n'est diffusé sans
//! authentification.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::AppState;
use crate::auth::Authed;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    #[serde(default)]
    pub track_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub position: f64,
    #[serde(default)]
    pub playing: bool,
    #[serde(default)]
    pub cover: String,
}

#[derive(Default, Clone, Debug)]
pub struct Presence {
    pub track: Option<NowPlaying>,
    pub updated_at: u64,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// `POST /api/presence` : le navigateur annonce ce qu'il écoute.
pub async fn set(
    _auth: Authed,
    State(state): State<Arc<AppState>>,
    Json(mut track): Json<NowPlaying>,
) -> Response {
    track.title = track.title.trim().chars().take(200).collect();
    track.artist = track.artist.trim().chars().take(200).collect();
    track.album = track.album.trim().chars().take(200).collect();
    track.track_id = track.track_id.chars().take(80).collect();
    if !track.position.is_finite() || track.position < 0.0 {
        track.position = 0.0;
    }
    if !track.duration.is_finite() || track.duration < 0.0 {
        track.duration = 0.0;
    }

    let mut presence = state.presence.write().unwrap();
    let empty = track.title.is_empty() && track.track_id.is_empty();
    presence.track = if empty { None } else { Some(track) };
    presence.updated_at = now_secs();
    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}

/// `DELETE /api/presence` : plus rien n'est joué.
pub async fn clear(_auth: Authed, State(state): State<Arc<AppState>>) -> Response {
    let mut presence = state.presence.write().unwrap();
    presence.track = None;
    presence.updated_at = now_secs();
    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}

/// `GET /api/presence` : état courant, avec la position estimée maintenant.
pub async fn get(_auth: Authed, State(state): State<Arc<AppState>>) -> Response {
    let now = now_secs();
    let presence = {
        let mut presence = state.presence.write().unwrap();
        // Le navigateur pousse son état toutes les 5 s. Sans nouvelle depuis
        // 60 s, l'onglet est probablement fermé : on ne laisse pas une
        // activité Discord fantôme.
        if let Some(track) = &presence.track
            && track.playing
            && now.saturating_sub(presence.updated_at) > 60
        {
            presence.track = None;
        }
        presence.clone()
    };
    let Some(mut track) = presence.track else {
        return Json(json!({ "track": null, "updatedAt": now })).into_response();
    };

    if track.playing {
        let drift = now.saturating_sub(presence.updated_at) as f64;
        track.position = (track.position + drift).min(if track.duration > 0.0 {
            track.duration
        } else {
            f64::MAX
        });
    }

    Json(json!({ "track": track, "updatedAt": now })).into_response()
}
