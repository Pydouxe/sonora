//! Recherche en ligne et complétion automatique des métadonnées des nouveaux titres.
//!
//! Le nom de fichier (et l'identifiant YouTube qu'il contient parfois) sert de point de départ.
//! YouTube oEmbed donne le titre et la chaîne, puis l'API publique Deezer fournit l'artiste,
//! l'album, la date, le genre, la position et la pochette. Rien n'est modifié sans correspondance
//! suffisamment fiable.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::tag::{Accessor, ItemKey, Tag};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};

use crate::artist_slug;
use crate::library::Track;

const MIN_SCORE: f64 = 0.72;
const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct Candidate {
    pub artists: Vec<String>,
    pub title: String,
    pub youtube_id: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct DeezerArtist {
    #[serde(default)]
    name: String,
    #[serde(default)]
    picture_xl: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct DeezerAlbum {
    #[serde(default)]
    id: u64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    cover_xl: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct DeezerTrack {
    #[serde(default)]
    id: u64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    duration: u32,
    #[serde(default)]
    artist: DeezerArtist,
    #[serde(default)]
    album: DeezerAlbum,
}

#[derive(Debug, Default, Deserialize)]
struct DeezerSearch {
    #[serde(default)]
    data: Vec<DeezerTrack>,
}

#[derive(Debug, Default, Deserialize)]
struct DeezerGenre {
    #[serde(default)]
    name: String,
}

#[derive(Debug, Default, Deserialize)]
struct DeezerGenres {
    #[serde(default)]
    data: Vec<DeezerGenre>,
}

#[derive(Debug, Default, Deserialize)]
struct DeezerAlbumTrack {
    #[serde(default)]
    id: u64,
}

#[derive(Debug, Default, Deserialize)]
struct DeezerAlbumTracks {
    #[serde(default)]
    data: Vec<DeezerAlbumTrack>,
}

#[derive(Debug, Default, Deserialize)]
struct DeezerAlbumDetail {
    #[serde(default)]
    title: String,
    #[serde(default)]
    release_date: Option<String>,
    #[serde(default)]
    artist: DeezerArtist,
    #[serde(default)]
    genres: DeezerGenres,
    #[serde(default)]
    tracks: DeezerAlbumTracks,
    #[serde(default)]
    cover_xl: Option<String>,
}

#[derive(Debug, Deserialize)]
struct YoutubeOEmbed {
    #[serde(default)]
    title: String,
    #[serde(default)]
    author_name: String,
}

#[derive(Debug)]
struct ResolvedMetadata {
    title: String,
    artist: String,
    album: String,
    album_artist: String,
    date: Option<String>,
    genre: Option<String>,
    track: Option<u32>,
    track_total: Option<u32>,
    disc: Option<u32>,
    cover: Vec<u8>,
    cover_mime: MimeType,
}

#[derive(Debug)]
struct MatchedTrack {
    track: DeezerTrack,
    album: DeezerAlbumDetail,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutotagSummary {
    pub candidates: usize,
    pub updated: usize,
    pub skipped: usize,
    pub failed: usize,
    pub updated_tracks: Vec<String>,
    pub skipped_tracks: Vec<String>,
    pub errors: Vec<String>,
}

// ---------------------------------------------------------------------------
// Analyse des noms de fichiers et similarité
// ---------------------------------------------------------------------------

fn is_youtube_id(value: &str) -> bool {
    value.len() == 11
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn extract_youtube_id(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let ch = text[i..].chars().next()?;
        if ch == '[' || ch == '(' {
            let close = if ch == '[' { ']' } else { ')' };
            let inner_start = i + ch.len_utf8();
            if let Some(rel) = text[inner_start..].find(close) {
                let inner_end = inner_start + rel;
                let inner = text[inner_start..inner_end].trim();
                if is_youtube_id(inner) {
                    return Some(inner.to_string());
                }
                i = inner_end + close.len_utf8();
                continue;
            }
        }
        i += ch.len_utf8();
    }
    None
}

/// Retire les segments entre crochets/parenthèses qui sont des identifiants YouTube ou
/// des mentions de montage (« clip officiel », « lyrics », etc.), sans toucher à
/// « (feat. …) ».
fn strip_noise_brackets(text: &str) -> (String, Option<String>) {
    let mut out = String::new();
    let mut youtube_id = None;
    let mut i = 0;
    let bytes = text.as_bytes();
    let noise_words = [
        "official",
        "clip",
        "video",
        "audio",
        "lyric",
        "paroles",
        "visualizer",
        "prod",
        "remaster",
        "4k",
        "hd",
    ];
    while i < bytes.len() {
        let ch = match text[i..].chars().next() {
            Some(c) => c,
            None => break,
        };
        if ch == '[' || ch == '(' {
            let close = if ch == '[' { ']' } else { ')' };
            let inner_start = i + ch.len_utf8();
            if let Some(rel) = text[inner_start..].find(close) {
                let inner_end = inner_start + rel;
                let inner = text[inner_start..inner_end].trim();
                if is_youtube_id(inner) {
                    youtube_id = Some(inner.to_string());
                    i = inner_end + close.len_utf8();
                    continue;
                }
                let lower = inner.to_lowercase();
                let noisy = lower.is_empty() || noise_words.iter().any(|w| lower.contains(w));
                if !noisy {
                    out.push(ch);
                    out.push_str(&text[inner_start..inner_end]);
                    out.push(close);
                }
                i = inner_end + close.len_utf8();
                continue;
            }
        }
        out.push(ch);
        i += ch.len_utf8();
    }
    (out, youtube_id)
}

fn collapse_spaces(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_parentheticals(text: &str) -> String {
    let mut out = String::new();
    let mut depth = 0usize;
    for ch in text.chars() {
        match ch {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out
}

fn clean_artist(raw: &str) -> String {
    let mut value = collapse_spaces(raw.trim().trim_matches(|c: char| " -–—|_\"'".contains(c)));
    let lower = value.to_lowercase();
    for suffix in [" - topic", " topic", " - vevo", " vevo"] {
        if lower.ends_with(suffix) {
            let keep = value.len() - suffix.len();
            value = value[..keep].trim().to_string();
            break;
        }
    }
    value
}

fn clean_title(raw: &str) -> String {
    collapse_spaces(raw.trim().trim_matches(|c: char| " -–—|_".contains(c)))
}

fn find_separator(text: &str) -> Option<(usize, usize)> {
    for sep in [" - ", " – ", " — "] {
        if let Some(pos) = text.find(sep) {
            return Some((pos, sep.len()));
        }
    }
    None
}

fn strip_leading_track_number(text: &str) -> String {
    if let Some((pos, sep_len)) = find_separator(text) {
        let left = text[..pos].trim();
        if !left.is_empty() && left.chars().all(|c| c.is_ascii_digit()) {
            return text[pos + sep_len..].trim().to_string();
        }
    }
    text.trim().to_string()
}

fn parse_artist_title(raw: &str) -> (Option<String>, String) {
    let text = strip_leading_track_number(&collapse_spaces(raw));
    if let Some((pos, sep_len)) = find_separator(&text) {
        let left = text[..pos].trim();
        let right = text[pos + sep_len..].trim();
        if !left.is_empty() && !right.is_empty() && left.chars().count() <= 50 {
            let artist = clean_artist(left);
            if !artist.is_empty() {
                return (Some(artist), clean_title(right));
            }
        }
    }
    (None, clean_title(&text))
}

fn push_unique_artist(artists: &mut Vec<String>, value: &str) {
    let cleaned = clean_artist(value);
    if cleaned.is_empty() {
        return;
    }
    let key = normalize(&cleaned);
    if key.is_empty() {
        return;
    }
    if !artists.iter().any(|existing| normalize(existing) == key) {
        artists.push(cleaned);
    }
}

fn strip_known_extension(text: &str) -> &str {
    let lower = text.to_lowercase();
    for ext in [
        ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".wav", ".aiff", ".aif",
        ".ape", ".wv", ".mpc", ".mp4", ".m4b",
    ] {
        if lower.ends_with(ext) {
            return &text[..text.len() - ext.len()];
        }
    }
    text
}

pub fn candidate_from_names(
    file_stem: &str,
    tagged_artist: Option<&str>,
    tagged_title: Option<&str>,
) -> Candidate {
    let file_stem = strip_known_extension(file_stem.trim());
    let (cleaned_stem, youtube_id) = strip_noise_brackets(file_stem);
    let (mut filename_artist, mut title) = parse_artist_title(&cleaned_stem);
    let mut artists = Vec::new();
    if let Some(artist) = filename_artist.take() {
        push_unique_artist(&mut artists, &artist);
    }

    if let Some(tag_title) = tagged_title {
        let trimmed = tag_title.trim();
        if !trimmed.is_empty()
            && trimmed != file_stem
            && extract_youtube_id(trimmed).is_none()
        {
            let (tag_artist, parsed_title) = parse_artist_title(trimmed);
            if !parsed_title.is_empty() {
                title = parsed_title;
            }
            if let Some(artist) = tag_artist {
                push_unique_artist(&mut artists, &artist);
            }
        }
    }
    if let Some(tag_artist) = tagged_artist {
        let trimmed = tag_artist.trim();
        if !trimmed.is_empty() && trimmed != "Artiste inconnu" {
            push_unique_artist(&mut artists, trimmed);
        }
    }
    if title.is_empty() {
        title = clean_title(&cleaned_stem);
    }
    Candidate {
        artists,
        title,
        youtube_id,
    }
}

pub fn enrich_candidate(
    mut candidate: Candidate,
    yt_title: Option<&str>,
    yt_author: Option<&str>,
) -> Candidate {
    if let Some(yt_title) = yt_title {
        let (artist, parsed_title) = parse_artist_title(yt_title);
        if let Some(artist) = artist {
            push_unique_artist(&mut candidate.artists, &artist);
        }
        if candidate.title.trim().is_empty() && !parsed_title.is_empty() {
            candidate.title = parsed_title;
        }
    }
    if let Some(author) = yt_author {
        push_unique_artist(&mut candidate.artists, author);
    }
    candidate
}

fn fold_char(ch: char) -> Option<char> {
    let lower = ch.to_lowercase().next().unwrap_or(ch);
    match lower {
        'à' | 'â' | 'ä' | 'á' | 'ã' | 'å' => Some('a'),
        'ç' => Some('c'),
        'é' | 'è' | 'ê' | 'ë' => Some('e'),
        'í' | 'ì' | 'î' | 'ï' => Some('i'),
        'ñ' => Some('n'),
        'ó' | 'ò' | 'ô' | 'ö' | 'õ' => Some('o'),
        'ú' | 'ù' | 'û' | 'ü' => Some('u'),
        'ý' | 'ÿ' => Some('y'),
        'œ' => Some('o'),
        'æ' => Some('a'),
        c if c.is_ascii_alphanumeric() => Some(c),
        _ => None,
    }
}

pub fn normalize(text: &str) -> String {
    let mut out = String::new();
    let mut pending_space = false;
    for ch in text.chars() {
        match fold_char(ch) {
            Some(c) => {
                if pending_space && !out.is_empty() {
                    out.push(' ');
                }
                pending_space = false;
                out.push(c);
            }
            None => pending_space = true,
        }
    }
    collapse_spaces(&out)
}

fn levenshtein(a: &[char], b: &[char]) -> usize {
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        cur[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != cb);
            cur[j + 1] = (prev[j + 1] + 1)
                .min(cur[j] + 1)
                .min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

pub fn similarity(a: &str, b: &str) -> f64 {
    let a: Vec<char> = normalize(a).chars().collect();
    let b: Vec<char> = normalize(b).chars().collect();
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    if a == b {
        return 1.0;
    }
    let distance = levenshtein(&a, &b);
    let max_len = a.len().max(b.len()) as f64;
    (1.0 - distance as f64 / max_len).clamp(0.0, 1.0)
}

fn artist_parts(artist: &str) -> Vec<String> {
    let mut prepared = String::with_capacity(artist.len());
    let lower = artist.to_lowercase();
    let mut i = 0;
    while i < lower.len() {
        let rest = &lower[i..];
        let mut matched = None;
        for sep in [" feat. ", " feat ", " featuring ", " with ", " et ", " x "] {
            if rest.starts_with(sep) {
                matched = Some(sep.len());
                break;
            }
        }
        if let Some(len) = matched {
            prepared.push('|');
            i += len;
        } else {
            let ch = rest.chars().next().unwrap();
            if "&,/".contains(ch) {
                prepared.push('|');
            } else {
                prepared.push(ch);
            }
            i += ch.len_utf8();
        }
    }
    prepared
        .split('|')
        .map(|part| clean_artist(part))
        .filter(|part| !part.is_empty())
        .collect()
}

pub fn artist_similarity(expected: &[String], found: &str) -> f64 {
    let found_norm = normalize(found);
    if found_norm.is_empty() {
        return 0.0;
    }
    let found_tokens: HashSet<String> = found_norm.split_whitespace().map(str::to_string).collect();
    let mut best = 0.0f64;
    for name in expected {
        let name_norm = normalize(name);
        if name_norm.is_empty() {
            continue;
        }
        best = best.max(similarity(&name_norm, &found_norm));
        for part in artist_parts(name) {
            let part_norm = normalize(&part);
            if part_norm.is_empty() {
                continue;
            }
            best = best.max(similarity(&part_norm, &found_norm));
            if found_norm == part_norm || found_tokens.contains(&part_norm) {
                best = 1.0;
            }
        }
    }
    best.clamp(0.0, 1.0)
}

fn numeric_tokens(text: &str) -> HashSet<String> {
    normalize(text)
        .split_whitespace()
        .filter(|token| token.chars().all(|c| c.is_ascii_digit()))
        .map(str::to_string)
        .collect()
}

fn title_similarity(a: &str, b: &str) -> f64 {
    let numbers_a = numeric_tokens(a);
    let numbers_b = numeric_tokens(b);
    if (!numbers_a.is_empty() || !numbers_b.is_empty()) && numbers_a != numbers_b {
        // « Pt. 11 » et « Pt. 2 » ne sont pas le même titre, même à une lettre près.
        return 0.0;
    }
    let direct = similarity(a, b);
    let stripped = similarity(&strip_parentheticals(a), &strip_parentheticals(b));
    direct.max(stripped)
}

pub fn needs_metadata(track: &Track) -> bool {
    track.artist == "Artiste inconnu"
        || track.album == "Album inconnu"
        || track.cover.is_none()
        || extract_youtube_id(&track.title).is_some()
}

fn score_result(candidate: &Candidate, duration: f64, result: &DeezerTrack) -> Option<f64> {
    if result.title.trim().is_empty() || result.artist.name.trim().is_empty() {
        return None;
    }
    let title_score = title_similarity(&candidate.title, &result.title);
    if title_score < 0.72 {
        return None;
    }
    let artist_score = if candidate.artists.is_empty() {
        1.0
    } else {
        let value = artist_similarity(&candidate.artists, &result.artist.name);
        if value < 0.62 {
            return None;
        }
        value
    };
    let duration_score = if duration <= 0.0 || result.duration == 0 {
        0.75
    } else {
        let diff = (duration - result.duration as f64).abs();
        if diff <= 3.0 {
            1.0
        } else if diff <= 8.0 {
            0.85
        } else if diff <= 15.0 {
            0.55
        } else if diff <= 25.0 {
            0.25
        } else {
            return None;
        }
    };
    let score = if candidate.artists.is_empty() {
        0.80 * title_score + 0.20 * duration_score
    } else {
        0.62 * title_score + 0.23 * artist_score + 0.15 * duration_score
    };
    Some(score)
}

// ---------------------------------------------------------------------------
// Réseau
// ---------------------------------------------------------------------------

fn http_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("Sonora/0.1 (https://github.com/Pydouxe/sonora)")
        .build()
        .map_err(|err| format!("client HTTP indisponible : {err}"))
}

fn throttle() {
    thread::sleep(Duration::from_millis(140));
}

fn fetch_youtube(client: &Client, id: &str) -> Option<(String, String)> {
    let response = client
        .get("https://www.youtube.com/oembed")
        .query(&[
            ("url", format!("https://www.youtube.com/watch?v={id}")),
            ("format", "json".to_string()),
        ])
        .send()
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let data: YoutubeOEmbed = response.json().ok()?;
    if data.title.trim().is_empty() {
        return None;
    }
    Some((data.title, data.author_name))
}

fn search_deezer(client: &Client, query: &str) -> Result<Vec<DeezerTrack>, String> {
    throttle();
    let response = client
        .get("https://api.deezer.com/search")
        .query(&[("q", query), ("limit", "8")])
        .send()
        .map_err(|err| format!("recherche Deezer impossible : {err}"))?;
    if !response.status().is_success() {
        return Err(format!("Deezer a répondu HTTP {}", response.status()));
    }
    let data: DeezerSearch = response
        .json()
        .map_err(|err| format!("réponse Deezer illisible : {err}"))?;
    Ok(data.data)
}

fn fetch_album(client: &Client, album_id: u64) -> Result<DeezerAlbumDetail, String> {
    throttle();
    let response = client
        .get(format!("https://api.deezer.com/album/{album_id}"))
        .send()
        .map_err(|err| format!("album Deezer indisponible : {err}"))?;
    if !response.status().is_success() {
        return Err(format!("Deezer a répondu HTTP {}", response.status()));
    }
    response
        .json()
        .map_err(|err| format!("détail d'album Deezer illisible : {err}"))
}

fn search_queries(candidate: &Candidate) -> Vec<String> {
    let mut queries = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |value: String| {
        let key = value.to_lowercase();
        if !value.trim().is_empty() && seen.insert(key) {
            queries.push(value);
        }
    };
    for artist in &candidate.artists {
        push(format!("{} {}", artist, candidate.title));
        let parts = artist_parts(artist);
        if parts.len() > 1 {
            for part in parts {
                push(format!("{} {}", part, candidate.title));
            }
        }
    }
    push(candidate.title.clone());
    queries.truncate(4);
    queries
}

fn choose_match(
    client: &Client,
    candidate: &Candidate,
    duration: f64,
) -> Result<Option<MatchedTrack>, String> {
    let mut best: Option<(f64, DeezerTrack)> = None;
    for query in search_queries(candidate) {
        let results = search_deezer(client, &query)?;
        for result in results {
            if let Some(score) = score_result(candidate, duration, &result) {
                let replace = best
                    .as_ref()
                    .map(|(best_score, _)| score > *best_score)
                    .unwrap_or(true);
                if replace {
                    best = Some((score, result));
                }
            }
        }
    }
    let Some((score, track)) = best else {
        return Ok(None);
    };
    if score < MIN_SCORE {
        return Ok(None);
    }
    let album = if track.album.id > 0 {
        fetch_album(client, track.album.id).unwrap_or_else(|_| DeezerAlbumDetail {
            title: track.album.title.clone(),
            cover_xl: track.album.cover_xl.clone(),
            ..DeezerAlbumDetail::default()
        })
    } else {
        DeezerAlbumDetail::default()
    };
    Ok(Some(MatchedTrack { track, album }))
}

fn pick_mime(data: &[u8]) -> Option<MimeType> {
    if data.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(MimeType::Jpeg)
    } else if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some(MimeType::Png)
    } else {
        None
    }
}

fn fetch_image(client: &Client, url: &str) -> Result<(Vec<u8>, MimeType), String> {
    let candidates = if url.contains("/1000x1000-") {
        vec![
            url.replace("/1000x1000-", "/1400x1400-"),
            url.to_string(),
        ]
    } else {
        vec![url.to_string()]
    };
    let mut last_error = String::from("aucune image");
    for candidate in candidates {
        let response = match client.get(&candidate).send() {
            Ok(response) => response,
            Err(err) => {
                last_error = format!("téléchargement impossible : {err}");
                continue;
            }
        };
        if !response.status().is_success() {
            last_error = format!("image HTTP {}", response.status());
            continue;
        }
        let bytes = match response.bytes() {
            Ok(bytes) => bytes,
            Err(err) => {
                last_error = format!("lecture de l'image impossible : {err}");
                continue;
            }
        };
        if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
            last_error = "image vide ou trop lourde".to_string();
            continue;
        }
        if let Some(mime) = pick_mime(&bytes) {
            return Ok((bytes.to_vec(), mime));
        }
        last_error = "format d'image non pris en charge".to_string();
    }
    Err(last_error)
}

// ---------------------------------------------------------------------------
// Écriture des fichiers
// ---------------------------------------------------------------------------

fn backup_original(music_dir: &Path, backup_root: &Path, path: &Path) -> Result<(), String> {
    let relative = path
        .strip_prefix(music_dir)
        .ok()
        .filter(|value| !value.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .or_else(|| path.file_name().map(PathBuf::from))
        .ok_or_else(|| "nom de fichier introuvable".to_string())?;
    let target = backup_root.join(relative);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("dossier de sauvegarde impossible : {err}"))?;
    }
    if !target.exists() {
        fs::copy(path, &target)
            .map_err(|err| format!("sauvegarde de l'original impossible : {err}"))?;
    }
    Ok(())
}

fn write_metadata(path: &Path, meta: &ResolvedMetadata) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "dossier du morceau introuvable".to_string())?;
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 8
                && value.chars().all(|c| c.is_ascii_alphanumeric())
        })
        .unwrap_or("mp3");
    let tmp = parent.join(format!(".sonora-autotag-{}.{ext}", std::process::id()));
    let _ = fs::remove_file(&tmp);
    fs::copy(path, &tmp).map_err(|err| format!("copie temporaire impossible : {err}"))?;

    let result = (|| -> Result<(), String> {
        let mut tagged =
            lofty::read_from_path(&tmp).map_err(|err| format!("lecture du fichier impossible : {err}"))?;
        if tagged.primary_tag().is_none() {
            let tag_type = tagged.primary_tag_type();
            tagged.insert_tag(Tag::new(tag_type));
        }
        let tag = tagged
            .primary_tag_mut()
            .ok_or_else(|| "aucun tag inscriptible dans ce fichier".to_string())?;
        tag.set_title(meta.title.clone());
        tag.set_artist(meta.artist.clone());
        tag.set_album(meta.album.clone());
        tag.insert_text(ItemKey::AlbumArtist, meta.album_artist.clone());
        if let Some(genre) = &meta.genre {
            if !genre.trim().is_empty() {
                tag.set_genre(genre.clone());
            }
        }
        if let Some(date) = &meta.date {
            if !date.trim().is_empty() {
                tag.insert_text(ItemKey::RecordingDate, date.clone());
            }
        }
        if let Some(track) = meta.track {
            tag.set_track(track);
        }
        if let Some(total) = meta.track_total {
            tag.set_track_total(total);
        }
        if let Some(disc) = meta.disc {
            tag.set_disk(disc);
        }
        tag.remove_picture_type(PictureType::CoverFront);
        tag.push_picture(
            Picture::unchecked(meta.cover.clone())
                .pic_type(PictureType::CoverFront)
                .mime_type(meta.cover_mime.clone())
                .build(),
        );
        tagged
            .save_to_path(&tmp, WriteOptions::default())
            .map_err(|err| format!("écriture des tags impossible : {err}"))?;

        let verified = lofty::read_from_path(&tmp)
            .map_err(|err| format!("relecture du fichier impossible : {err}"))?;
        let tag = verified
            .primary_tag()
            .or_else(|| verified.first_tag())
            .ok_or_else(|| "tags absents après écriture".to_string())?;
        let title_ok = tag
            .title()
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false);
        let artist_ok = tag
            .artist()
            .map(|value| value.trim() == meta.artist.trim())
            .unwrap_or(false);
        if !title_ok || !artist_ok || tag.pictures().is_empty() {
            return Err("vérification des tags échouée".to_string());
        }
        Ok(())
    })();

    match result {
        Ok(()) => {
            if let Err(err) = fs::rename(&tmp, path) {
                let _ = fs::remove_file(&tmp);
                return Err(format!("remplacement du fichier impossible : {err}"));
            }
            Ok(())
        }
        Err(err) => {
            let _ = fs::remove_file(&tmp);
            Err(err)
        }
    }
}

fn save_artist_image(
    client: &Client,
    artist_images_dir: &Path,
    artist: &str,
    picture_url: Option<&str>,
) {
    let Some(url) = picture_url.filter(|value| !value.trim().is_empty()) else {
        return;
    };
    let slug = artist_slug(artist);
    if slug.is_empty() {
        return;
    }
    let target = artist_images_dir.join(format!("{slug}.jpg"));
    if target.exists() {
        return;
    }
    let Ok((bytes, mime)) = fetch_image(client, url) else {
        return;
    };
    let ext = match mime {
        MimeType::Png => "png",
        _ => "jpg",
    };
    let target = artist_images_dir.join(format!("{slug}.{ext}"));
    if target.exists() {
        return;
    }
    if fs::create_dir_all(artist_images_dir).is_err() {
        return;
    }
    let tmp = artist_images_dir.join(format!(".sonora-artist-{}.tmp", std::process::id()));
    if fs::write(&tmp, &bytes).is_ok() && fs::rename(&tmp, &target).is_err() {
        let _ = fs::remove_file(&tmp);
    }
}

fn resolve_metadata(matched: &MatchedTrack, cover: Vec<u8>, cover_mime: MimeType) -> ResolvedMetadata {
    let track = &matched.track;
    let detail = &matched.album;
    let album = if detail.title.trim().is_empty() {
        track.album.title.clone()
    } else {
        detail.title.clone()
    };
    let album_artist = if detail.artist.name.trim().is_empty() {
        track.artist.name.clone()
    } else {
        detail.artist.name.clone()
    };
    let date = detail
        .release_date
        .as_ref()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let genre = detail
        .genres
        .data
        .first()
        .map(|genre| genre.name.trim().to_string())
        .filter(|value| !value.is_empty());
    let total = detail.tracks.data.len();
    let position = if total > 0 && track.id > 0 {
        detail
            .tracks
            .data
            .iter()
            .position(|item| item.id == track.id)
            .map(|index| index as u32 + 1)
    } else {
        None
    };
    ResolvedMetadata {
        title: track.title.clone(),
        artist: track.artist.name.clone(),
        album,
        album_artist,
        date,
        genre,
        track: position,
        track_total: if total > 0 { Some(total as u32) } else { None },
        disc: if total > 0 { Some(1) } else { None },
        cover,
        cover_mime,
    }
}

pub fn run(
    music_dir: &Path,
    artist_images_dir: &Path,
    backup_root: &Path,
    tracks: &[Track],
) -> AutotagSummary {
    let candidates: Vec<&Track> = tracks.iter().filter(|track| needs_metadata(track)).collect();
    let mut summary = AutotagSummary {
        candidates: candidates.len(),
        updated: 0,
        skipped: 0,
        failed: 0,
        updated_tracks: Vec::new(),
        skipped_tracks: Vec::new(),
        errors: Vec::new(),
    };
    if candidates.is_empty() {
        return summary;
    }
    let client = match http_client() {
        Ok(client) => client,
        Err(err) => {
            summary.errors.push(err);
            summary.failed = candidates.len();
            return summary;
        }
    };

    for track in candidates {
        let label = track
            .path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(&track.title)
            .to_string();
        let stem = track
            .path
            .file_stem()
            .and_then(|name| name.to_str())
            .unwrap_or(&track.title);
        let tagged_artist = (track.artist != "Artiste inconnu").then_some(track.artist.as_str());
        let tagged_title = (track.title != stem).then_some(track.title.as_str());
        let mut candidate = candidate_from_names(stem, tagged_artist, tagged_title);
        if let Some(id) = candidate.youtube_id.clone() {
            if let Some((yt_title, yt_author)) = fetch_youtube(&client, &id) {
                candidate = enrich_candidate(candidate, Some(&yt_title), Some(&yt_author));
            }
        }

        let matched = match choose_match(&client, &candidate, track.duration) {
            Ok(Some(matched)) => matched,
            Ok(None) => {
                summary.skipped += 1;
                summary.skipped_tracks.push(format!("{label} — correspondance introuvable"));
                continue;
            }
            Err(err) => {
                summary.failed += 1;
                summary.errors.push(format!("{label} : {err}"));
                continue;
            }
        };

        let cover_url = matched
            .album
            .cover_xl
            .clone()
            .or_else(|| matched.track.album.cover_xl.clone());
        let Some(cover_url) = cover_url else {
            summary.skipped += 1;
            summary
                .skipped_tracks
                .push(format!("{label} — pochette introuvable"));
            continue;
        };
        let (cover, cover_mime) = match fetch_image(&client, &cover_url) {
            Ok(image) => image,
            Err(err) => {
                summary.failed += 1;
                summary
                    .errors
                    .push(format!("{label} : pochette illisible ({err})"));
                continue;
            }
        };
        let meta = resolve_metadata(&matched, cover, cover_mime);

        if let Err(err) = backup_original(music_dir, backup_root, &track.path) {
            summary.failed += 1;
            summary.errors.push(format!("{label} : {err}"));
            continue;
        }
        if let Err(err) = write_metadata(&track.path, &meta) {
            summary.failed += 1;
            summary.errors.push(format!("{label} : {err}"));
            continue;
        }

        let picture_url = matched
            .album
            .artist
            .picture_xl
            .as_deref()
            .or(matched.track.artist.picture_xl.as_deref());
        save_artist_image(&client, artist_images_dir, &meta.artist, picture_url);

        summary.updated += 1;
        summary.updated_tracks.push(format!("{} — {}", meta.artist, meta.title));
        println!("[autotag] {} → {} — {} ({})", label, meta.artist, meta.title, meta.album);
    }
    summary
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_track(artist: &str, album: &str, title: &str, cover: Option<&str>) -> Track {
        Track {
            id: "id".to_string(),
            title: title.to_string(),
            artist: artist.to_string(),
            album: album.to_string(),
            album_artist: artist.to_string(),
            genre: None,
            year: None,
            track_number: 0,
            disc_number: 0,
            duration: 180.0,
            mime: "audio/mpeg".to_string(),
            cover: cover.map(str::to_string),
            size: 1,
            path: PathBuf::from(format!("/tmp/{title}.mp3")),
        }
    }

    fn deezer_track(title: &str, artist: &str, duration: u32) -> DeezerTrack {
        DeezerTrack {
            id: 1,
            title: title.to_string(),
            duration,
            artist: DeezerArtist {
                name: artist.to_string(),
                picture_xl: None,
            },
            album: DeezerAlbum {
                id: 10,
                title: "Album".to_string(),
                cover_xl: None,
            },
        }
    }

    #[test]
    fn extracts_youtube_id_from_brackets() {
        assert_eq!(extract_youtube_id("WARZONE [ROm4LlNkOw8]"), Some("ROm4LlNkOw8".into()));
        assert_eq!(extract_youtube_id("DOLCE VITA (JOdl3ij9ZJU)"), Some("JOdl3ij9ZJU".into()));
        assert_eq!(extract_youtube_id("01 - INTRO [PkI1Lfl7Axw].mp3"), Some("PkI1Lfl7Axw".into()));
        assert_eq!(extract_youtube_id("HLD - WARZONE"), None);
        assert_eq!(extract_youtube_id("Titre [trop court]"), None);
    }

    #[test]
    fn parses_track_number_and_artist_title() {
        let c = candidate_from_names("01 - INTRO [PkI1Lfl7Axw].mp3", None, None);
        assert_eq!(c.artists, Vec::<String>::new());
        assert_eq!(c.title, "INTRO");
        assert_eq!(c.youtube_id.as_deref(), Some("PkI1Lfl7Axw"));

        let c = candidate_from_names("1PLIKÉ140 - FREESTYLE 1PLIKTOI BIEN [fUPXPJ4jC8g]", None, None);
        assert_eq!(c.artists, vec!["1PLIKÉ140"]);

        let c = candidate_from_names("EST-CE QUE T’ASSUMES ？ [THfvBEirZeE].mp3", None, None);
        assert!(c.artists.is_empty());
        assert_eq!(c.title, "EST-CE QUE T’ASSUMES ？");

        let c = candidate_from_names("L'ANCIEN (feat. KLM) [gZs51UDo8ls]", None, None);
        assert!(c.artists.is_empty());
        assert_eq!(c.title, "L'ANCIEN (feat. KLM)");
    }

    #[test]
    fn enriches_with_youtube_title_and_author() {
        let c = candidate_from_names("WARZONE [ROm4LlNkOw8]", None, None);
        let c = enrich_candidate(c, Some("HLD - WARZONE"), Some("HLD"));
        assert_eq!(c.artists, vec!["HLD"]);
        assert_eq!(c.title, "WARZONE");

        let c = candidate_from_names("PTSD [aBbH-nSCUMo]", None, None);
        let c = enrich_candidate(c, Some("PTSD"), Some("Dvgz - Topic"));
        assert_eq!(c.artists, vec!["Dvgz"]);
    }

    #[test]
    fn normalizes_accents_and_apostrophes() {
        assert_eq!(normalize("1PLIKÉ140"), "1plike140");
        assert_eq!(normalize("Y’A PAS D’REFRAIN"), "y a pas d refrain");
        assert_eq!(similarity("L'ANCIEN", "l ancien"), 1.0);
    }

    #[test]
    fn collaboration_artist_matches_one_member() {
        let expected = vec!["HLD & 1PLIKÉ140".to_string(), "1PLIKÉ140".to_string()];
        assert_eq!(artist_similarity(&expected, "HLD"), 1.0);
        assert!(artist_similarity(&expected, "1PLIKÉ140") >= 0.99);
        assert!(artist_similarity(&expected, "PNL") < 0.3);
    }

    #[test]
    fn scores_good_match_and_rejects_bad_artist_or_duration() {
        let candidate = Candidate {
            artists: vec!["HLD".to_string()],
            title: "WARZONE".to_string(),
            youtube_id: None,
        };
        let good = deezer_track("WARZONE", "HLD", 140);
        assert!(score_result(&candidate, 134.0, &good).unwrap() >= 0.85);

        let wrong_artist = deezer_track("WARZONE", "PNL", 140);
        assert!(score_result(&candidate, 134.0, &wrong_artist).is_none());

        let wrong_duration = deezer_track("WARZONE", "HLD", 400);
        assert!(score_result(&candidate, 134.0, &wrong_duration).is_none());

        let non_feat = Candidate {
            artists: vec!["HLD".to_string()],
            title: "L'ANCIEN (feat. KLM)".to_string(),
            youtube_id: None,
        };
        let result = deezer_track("L'ANCIEN", "HLD", 152);
        assert!(score_result(&non_feat, 150.0, &result).unwrap() >= 0.8);

        let numbered = Candidate {
            artists: vec!["HLD".to_string()],
            title: "SEKLENLAND, PT. 11".to_string(),
            youtube_id: None,
        };
        let other_part = deezer_track("Seklenland, Pt.2", "HLD", 133);
        assert!(score_result(&numbered, 132.7, &other_part).is_none());
        let same_part = deezer_track("SEKLENLAND, PT. 11", "HLD", 133);
        assert!(score_result(&numbered, 132.7, &same_part).unwrap() >= 0.85);
    }

    #[test]
    fn detects_incomplete_tracks() {
        assert!(needs_metadata(&sample_track("Artiste inconnu", "Album inconnu", "INTRO", None)));
        assert!(needs_metadata(&sample_track("HLD", "DROGUE 2", "INTRO", None)));
        assert!(needs_metadata(&sample_track("HLD", "Album inconnu", "INTRO", Some("c"))));
        assert!(needs_metadata(&sample_track("HLD", "DROGUE 2", "INTRO [PkI1Lfl7Axw]", Some("c"))));
        assert!(!needs_metadata(&sample_track("HLD", "DROGUE 2", "INTRO", Some("c"))));
    }
}
