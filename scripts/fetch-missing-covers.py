#!/usr/bin/env python3
"""Cherche en ligne les pochettes des morceaux qui n'en ont pas.

Utilise l'API publique Deezer (sans clé ni compte). Les images sont enregistrées
dans un dossier séparé, sans modifier les fichiers audio.

Nom de fichier : « Artiste - Titre.jpg » (ou le titre d'origine si l'artiste
n'est pas identifiable). Un rapport CSV indique les correspondances trouvées et
celles à vérifier.
"""

from __future__ import annotations

import csv
import json
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from difflib import SequenceMatcher
from pathlib import Path

BASE = "http://127.0.0.1:8080"
SESSIONS = Path.home() / ".config" / "sonora" / "sessions.json"
DEST = Path.home() / "Images" / "Sonora - Pochettes manquantes"
API = "https://api.deezer.com/search?q={query}&limit=8"


def token() -> str:
    data = json.loads(SESSIONS.read_text())
    sessions = data.get("sessions") or []
    if not sessions:
        sys.exit("Aucune session Sonora : ouvre le site et connecte-toi d'abord.")
    return sessions[0] if isinstance(sessions[0], str) else sessions[0]["token"]


def api(path: str, auth: str) -> bytes:
    request = urllib.request.Request(BASE + path, headers={"Cookie": f"sonora_session={auth}"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.read()


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = text.casefold()
    text = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", text)
    text = re.sub(r"\b(visualizer|official|audio|video|clip|officiel|lyrics|paroles|prod)\b", " ", text)
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def similarity(a: str, b: str) -> float:
    a, b = normalize(a), normalize(b)
    if not a or not b:
        return 0.0
    return SequenceMatcher(None, a, b).ratio()


def clean_title(raw: str) -> tuple[str, str]:
    """Retourne (artiste probable, titre nettoyé)."""
    text = re.sub(r"\[[^\]]*\]", " ", raw)
    text = re.sub(r"\((?:visualizer|official[^)]*|audio|video|clip[^)]*|lyrics|paroles)\)", " ", text, flags=re.I)
    text = re.sub(r"^\s*\d{1,2}\s*[-.)]\s*", "", text)
    text = re.sub(r"\s+", " ", text).strip(" -–—")

    artist = ""
    # « Artiste - Titre » (le premier séparateur)
    match = re.match(r"^(.{2,40}?)\s+[-–—]\s+(.+)$", text)
    if match:
        left, right = match.group(1).strip(), match.group(2).strip()
        if left and right:
            artist, text = left, right
    return artist, text


def safe(name: str, limit: int = 100) -> str:
    name = unicodedata.normalize("NFC", name)
    name = name.replace("/", "⧸").replace("\\", "⧸")
    name = re.sub(r'[<>:"|?*\x00-\x1f]', " ", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    return (name or "Sans nom")[:limit].strip(" .")


def search(query: str) -> list[dict]:
    url = API.format(query=urllib.parse.quote(query))
    request = urllib.request.Request(url, headers={"User-Agent": "Sonora/0.1"})
    with urllib.request.urlopen(request, timeout=25) as response:
        data = json.loads(response.read())
    return data.get("data") or []


def best_result(artist: str, title: str) -> tuple[dict | None, float]:
    query = f"{artist} {title}".strip() if artist else title
    results = search(query)
    scored = []
    for item in results:
        if not isinstance(item, dict) or not item.get("album"):
            continue
        title_score = similarity(title, item.get("title", ""))
        artist_score = similarity(artist, (item.get("artist") or {}).get("name", "")) if artist else 0.0
        if artist:
            score = 0.7 * title_score + 0.3 * artist_score
            if title_score < 0.7 or artist_score < 0.55:
                continue
        else:
            score = title_score
            if title_score < 0.82:
                continue
        scored.append((score, item))
    if not scored:
        return None, 0.0
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return scored[0][1], scored[0][0]


def main() -> None:
    auth = token()
    library = json.loads(api("/api/library", auth))
    tracks = library.get("tracks", [])

    DEST.mkdir(parents=True, exist_ok=True)
    used: set[str] = set()
    report: list[tuple[str, str, str, str, str, str]] = []
    found = 0

    for track in tracks:
        if track.get("cover"):
            continue
        raw = (track.get("title") or "").strip()
        if not raw:
            continue
        artist, title = clean_title(raw)
        try:
            item, score = best_result(artist, title)
        except OSError as error:
            print(f"! recherche impossible pour « {raw} » : {error}", file=sys.stderr)
            item, score = None, 0.0
        time.sleep(0.4)

        if not item:
            report.append((raw, artist, title, "", "", "introuvable"))
            print(f"  ✗ {raw}")
            continue

        found_artist = (item.get("artist") or {}).get("name", "")
        found_title = item.get("title", "")
        album = (item.get("album") or {}).get("title", "")
        cover_url = (item.get("album") or {}).get("cover_xl") or ""
        if not cover_url:
            report.append((raw, artist, title, found_artist, found_title, "sans image"))
            continue

        display_artist = artist or found_artist
        base = safe(f"{display_artist} - {title or found_title}" if display_artist else found_title)
        filename = f"{base}.jpg"
        counter = 2
        while filename.lower() in used:
            filename = f"{base} ({counter}).jpg"
            counter += 1
        used.add(filename.lower())

        try:
            request = urllib.request.Request(cover_url, headers={"User-Agent": "Sonora/0.1"})
            with urllib.request.urlopen(request, timeout=30) as response:
                (DEST / filename).write_bytes(response.read())
        except OSError as error:
            print(f"! téléchargement impossible pour « {raw} » : {error}", file=sys.stderr)
            report.append((raw, artist, title, found_artist, found_title, f"erreur: {error}"))
            continue

        found += 1
        report.append((raw, artist, title, found_artist, found_title, filename))
        print(f"  ✓ {filename}  ({found_artist} — {found_title}, album {album}, {score:.0%})")

    with (DEST / "rapport.csv").open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle, delimiter=";")
        writer.writerow(["Fichier d'origine", "Artiste deviné", "Titre nettoyé", "Artiste trouvé", "Titre trouvé", "Pochette"])
        writer.writerows(report)

    print()
    print(f"Pochettes trouvées : {found} / {len(report)}")
    print(f"Dossier : {DEST}")


if __name__ == "__main__":
    main()
