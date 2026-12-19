//! Scanning of the local music folder and metadata extraction.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use lofty::file::AudioFile;
use lofty::file::TaggedFileExt;
use lofty::tag::{Accessor, ItemKey};
use serde::Serialize;
use walkdir::WalkDir;

pub const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "m4a", "aac", "ogg", "oga", "opus", "wav", "aiff", "aif", "ape", "wv", "mpc",
    "mp4", "m4b",
];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub genre: Option<String>,
    pub year: Option<u32>,
    pub track_number: u32,
    pub disc_number: u32,
    pub duration: f64,
    pub mime: String,
    pub cover: Option<String>,
    pub size: u64,
    #[serde(skip)]
    pub path: PathBuf,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Album {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub year: Option<u32>,
    pub cover: Option<String>,
    pub duration: f64,
    pub track_ids: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Artist {
    pub name: String,
    pub album_count: usize,
    pub track_count: usize,
    /// Identifiant de la photo d'artiste (voir `artist-images/`), si présente.
    pub image: Option<String>,
}

pub struct Cover {
    pub mime: String,
    pub bytes: Arc<Vec<u8>>,
}

#[derive(Default)]
pub struct Library {
    pub tracks: Vec<Track>,
    pub albums: Vec<Album>,
    pub artists: Vec<Artist>,
    pub by_id: HashMap<String, usize>,
    pub total_duration: f64,
    pub scanned_at: String,
    pub scan_errors: usize,
}

pub struct ScanResult {
    pub library: Library,
    pub covers: HashMap<String, Cover>,
}

impl Library {
    pub fn track(&self, id: &str) -> Option<&Track> {
        self.by_id.get(id).and_then(|i| self.tracks.get(*i))
    }
}

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn make_id(seed: &str) -> String {
    format!("{:016x}", fnv1a(seed.as_bytes()))
}

fn guess_mime(ext: &str) -> &'static str {
    match ext {
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "m4a" | "mp4" | "m4b" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "wav" => "audio/wav",
        "aiff" | "aif" => "audio/aiff",
        "ape" => "audio/x-ape",
        "wv" => "audio/x-wavpack",
        "mpc" => "audio/x-musepack",
        _ => "application/octet-stream",
    }
}

fn sniff_image_mime(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("image/png")
    } else if data.starts_with(b"GIF8") {
        Some("image/gif")
    } else if data.len() > 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        Some("image/webp")
    } else if data.starts_with(b"BM") {
        Some("image/bmp")
    } else {
        None
    }
}

fn clean(value: Option<std::borrow::Cow<'_, str>>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn read_track(path: &Path) -> Option<(Track, Option<Cover>)> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())?;
    if !AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        return None;
    }

    let metadata = std::fs::metadata(path).ok()?;
    if metadata.len() == 0 {
        return None;
    }

    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Piste inconnue")
        .to_string();
    let folder = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .unwrap_or("");

    let mut title = stem.clone();
    let mut artist = String::new();
    let mut album = String::new();
    let mut album_artist = String::new();
    let mut genre = None;
    let mut year = None;
    let mut track_number = 0u32;
    let mut disc_number = 0u32;
    let mut duration = 0f64;
    let mut cover: Option<Cover> = None;

    if let Ok(tagged) = lofty::read_from_path(path) {
        let props = tagged.properties();
        duration = props.duration().as_secs_f64();
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(t) = clean(tag.title()) {
                title = t;
            }
            if let Some(a) = clean(tag.artist()) {
                artist = a;
            }
            if let Some(a) = clean(tag.album()) {
                album = a;
            }
            if let Some(a) = tag.get_string(ItemKey::AlbumArtist) {
                let a = a.trim();
                if !a.is_empty() {
                    album_artist = a.to_string();
                }
            }
            genre = clean(tag.genre());
            year = tag
                .get_string(ItemKey::Year)
                .or_else(|| tag.get_string(ItemKey::RecordingDate))
                .and_then(|y| y.get(0..4).and_then(|s| s.parse::<u32>().ok()));
            track_number = tag.track().unwrap_or(0);
            disc_number = tag.disk().unwrap_or(0);

            if let Some(picture) = tag.pictures().first() {
                let data = picture.data();
                if !data.is_empty() {
                    let mime = sniff_image_mime(data)
                        .map(str::to_string)
                        .or_else(|| picture.mime_type().map(|m| m.to_string()))
                        .filter(|m| m.starts_with("image/"))
                        .unwrap_or_else(|| "image/jpeg".to_string());
                    cover = Some(Cover {
                        mime,
                        bytes: Arc::new(data.to_vec()),
                    });
                }
            }
        }
    }

    let cover_id = cover
        .as_ref()
        .map(|c| make_id(&format!("cover:{}:{}", c.mime, fnv1a(&c.bytes))));

    finalize(
        path,
        &stem,
        folder,
        title,
        artist,
        album,
        album_artist,
        genre,
        year,
        track_number,
        disc_number,
        duration,
        &ext,
        metadata.len(),
        cover_id,
        cover,
    )
}

#[allow(clippy::too_many_arguments)]
fn finalize(
    path: &Path,
    stem: &str,
    folder: &str,
    title: String,
    artist: String,
    album: String,
    album_artist: String,
    genre: Option<String>,
    year: Option<u32>,
    track_number: u32,
    disc_number: u32,
    duration: f64,
    ext: &str,
    size: u64,
    cover_id: Option<String>,
    cover: Option<Cover>,
) -> Option<(Track, Option<Cover>)> {
    let artist = if artist.is_empty() {
        "Artiste inconnu".to_string()
    } else {
        artist
    };
    let album = if album.is_empty() {
        if folder.is_empty() {
            "Album inconnu".to_string()
        } else {
            folder.to_string()
        }
    } else {
        album
    };
    let album_artist = if album_artist.is_empty() {
        artist.clone()
    } else {
        album_artist
    };
    let id = make_id(&format!("track:{}", path.to_string_lossy()));
    let mime = guess_mime(ext).to_string();
    let track = Track {
        id,
        title: if title.trim().is_empty() {
            stem.to_string()
        } else {
            title
        },
        artist,
        album,
        album_artist,
        genre,
        year,
        track_number,
        disc_number,
        duration,
        mime,
        cover: cover_id,
        size,
        path: path.to_path_buf(),
    };
    Some((track, cover))
}

pub fn scan(dir: &Path) -> ScanResult {
    let mut tracks = Vec::new();
    let mut covers: HashMap<String, Cover> = HashMap::new();
    let mut errors = 0usize;

    for entry in WalkDir::new(dir)
        .follow_links(true)
        .into_iter()
        .filter_entry(|entry| {
            // Ignore les fichiers et dossiers cachés (sauvegardes, corbeille…),
            // sans pour autant arrêter le parcours à la racine choisie.
            entry.depth() == 0 || !entry.file_name().to_string_lossy().starts_with('.')
        })
        .filter_map(|e| e.ok())
    {
        let path = entry.path();
        if !entry.file_type().is_file() {
            continue;
        }
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name.starts_with('.') {
            continue;
        }
        match read_track(path) {
            Some((track, cover)) => {
                if let (Some(id), Some(cover)) = (track.cover.clone(), cover) {
                    covers.entry(id).or_insert(cover);
                }
                tracks.push(track);
            }
            None => {
                if path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| AUDIO_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
                    .unwrap_or(false)
                {
                    errors += 1;
                }
            }
        }
    }

    tracks.sort_by(|a, b| {
        a.album_artist
            .to_lowercase()
            .cmp(&b.album_artist.to_lowercase())
            .then(a.album.to_lowercase().cmp(&b.album.to_lowercase()))
            .then(a.disc_number.cmp(&b.disc_number))
            .then(a.track_number.cmp(&b.track_number))
            .then(a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });

    let mut by_id = HashMap::with_capacity(tracks.len());
    let mut total_duration = 0f64;
    for (i, track) in tracks.iter().enumerate() {
        by_id.insert(track.id.clone(), i);
        total_duration += track.duration;
    }

    // Group tracks into albums, keeping the sorted order.
    let mut album_index: HashMap<String, usize> = HashMap::new();
    let mut albums: Vec<Album> = Vec::new();
    for track in &tracks {
        let key = format!("{}\u{1}{}", track.album, track.album_artist);
        let idx = *album_index.entry(key.clone()).or_insert_with(|| {
            albums.push(Album {
                id: make_id(&format!("album:{key}")),
                title: track.album.clone(),
                artist: track.album_artist.clone(),
                year: track.year,
                cover: track.cover.clone(),
                duration: 0.0,
                track_ids: Vec::new(),
            });
            albums.len() - 1
        });
        let album = &mut albums[idx];
        if album.cover.is_none() {
            album.cover = track.cover.clone();
        }
        if album.year.is_none() {
            album.year = track.year;
        }
        album.duration += track.duration;
        album.track_ids.push(track.id.clone());
    }

    albums.sort_by(|a, b| {
        a.artist
            .to_lowercase()
            .cmp(&b.artist.to_lowercase())
            .then(a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });

    let mut artist_rows: HashMap<String, (usize, usize)> = HashMap::new();
    for album in &albums {
        let row = artist_rows.entry(album.artist.clone()).or_insert((0, 0));
        row.0 += 1;
        row.1 += album.track_ids.len();
    }
    let mut artists: Vec<Artist> = artist_rows
        .into_iter()
        .map(|(name, (album_count, track_count))| Artist {
            name,
            album_count,
            track_count,
            image: None,
        })
        .collect();
    artists.sort_by_key(|a| a.name.to_lowercase());

    let scanned_at = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_default();

    ScanResult {
        library: Library {
            tracks,
            albums,
            artists,
            by_id,
            total_duration,
            scanned_at,
            scan_errors: errors,
        },
        covers,
    }
}

/// Cheap fingerprint of the music folder used to detect changes without
/// re-reading every tag on each check.
pub fn fingerprint(dir: &Path) -> u64 {
    let mut parts: Vec<String> = Vec::new();
    for entry in WalkDir::new(dir)
        .follow_links(true)
        .into_iter()
        .filter_map(|e| e.ok())
        .take(50_000)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !AUDIO_EXTENSIONS.contains(&ext.as_str()) {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        parts.push(format!(
            "{}:{}:{}",
            path.to_string_lossy(),
            meta.len(),
            modified
        ));
    }
    parts.sort();
    fnv1a(parts.join("|").as_bytes())
}
