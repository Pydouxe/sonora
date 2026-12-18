//! Audio streaming with HTTP Range support (required for seeking on iOS).

use std::io::SeekFrom;
use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

use crate::AppState;
use crate::auth::Authed;

struct Range {
    start: u64,
    end: u64,
}

fn parse_range(raw: &str, len: u64) -> Option<Range> {
    let spec = raw.strip_prefix("bytes=")?;
    // Only the first range is honoured; browsers and iOS never need more.
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;

    let (start, end) = if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        (len.saturating_sub(suffix), len.saturating_sub(1))
    } else {
        let start: u64 = start_s.parse().ok()?;
        let end: u64 = if end_s.is_empty() {
            len.saturating_sub(1)
        } else {
            end_s.parse().ok()?
        };
        (start, end.min(len.saturating_sub(1)))
    };

    if start > end || start >= len {
        return None;
    }
    Some(Range { start, end })
}

fn value(v: &str) -> HeaderValue {
    HeaderValue::from_str(v).unwrap_or_else(|_| HeaderValue::from_static(""))
}

pub async fn stream_audio(
    State(state): State<Arc<AppState>>,
    _auth: Authed,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let track = {
        let library = state.library.read().unwrap();
        match library.track(&id) {
            Some(track) => (track.path.clone(), track.mime.clone()),
            None => return (StatusCode::NOT_FOUND, "Piste introuvable").into_response(),
        }
    };
    let (path, mime): (PathBuf, String) = track;

    let mut file = match File::open(&path).await {
        Ok(file) => file,
        Err(err) => {
            eprintln!("[stream] impossible d'ouvrir {}: {err}", path.display());
            return (StatusCode::NOT_FOUND, "Fichier introuvable").into_response();
        }
    };

    let len = match file.metadata().await {
        Ok(meta) => meta.len(),
        Err(_) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Fichier illisible").into_response();
        }
    };

    if len == 0 {
        return (StatusCode::NO_CONTENT).into_response();
    }

    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| parse_range(raw, len));

    let (status, start, end) = match range {
        Some(range) => (StatusCode::PARTIAL_CONTENT, range.start, range.end),
        None => {
            // If a Range header was present but unsupported, answer 416.
            if headers.contains_key(header::RANGE) {
                let mut response =
                    (StatusCode::RANGE_NOT_SATISFIABLE, "Plage invalide").into_response();
                response
                    .headers_mut()
                    .insert(header::CONTENT_RANGE, value(&format!("bytes */{len}")));
                return response;
            }
            (StatusCode::OK, 0, len - 1)
        }
    };

    if start > 0
        && let Err(err) = file.seek(SeekFrom::Start(start)).await
    {
        eprintln!("[stream] seek impossible: {err}");
        return (StatusCode::INTERNAL_SERVER_ERROR, "Erreur de lecture").into_response();
    }

    let body_len = end - start + 1;
    let reader = file.take(body_len);
    let stream = ReaderStream::new(reader);

    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = status;
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, value(&mime));
    h.insert(header::CONTENT_LENGTH, value(&body_len.to_string()));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    if status == StatusCode::PARTIAL_CONTENT {
        h.insert(
            header::CONTENT_RANGE,
            value(&format!("bytes {start}-{end}/{len}")),
        );
    }
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("inline"),
    );

    response
}
