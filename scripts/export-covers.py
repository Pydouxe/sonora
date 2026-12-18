#!/usr/bin/env python3
"""Exporte les pochettes intégrées aux morceaux de Sonora.

Les pochettes sont récupérées via l'API du serveur Sonora (qui lit les tags des
fichiers), puis enregistrées avec un nom lisible :
    Artiste - Album.jpg  (ou Artiste - Titre s'il n'y a pas d'album)

Un fichier index.csv liste chaque morceau et sa pochette.
"""

from __future__ import annotations

import csv
import json
import re
import sys
import unicodedata
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:8080"
SESSIONS = Path.home() / ".config" / "sonora" / "sessions.json"
DEST = Path.home() / "Images" / "Sonora - Pochettes"

EXTENSIONS = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}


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


def safe(name: str, limit: int = 90) -> str:
    name = unicodedata.normalize("NFC", name)
    name = name.replace("/", "⧸").replace("\\", "⧸")
    name = re.sub(r'[<>:"|?*\x00-\x1f]', " ", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    return (name or "Sans nom")[:limit].strip(" .")


def main() -> None:
    auth = token()
    library = json.loads(api("/api/library", auth))
    tracks = library.get("tracks", [])
    if not tracks:
        sys.exit("Bibliothèque vide.")

    DEST.mkdir(parents=True, exist_ok=True)

    covers: dict[str, tuple[str, str]] = {}  # cover_id -> (filename, mime)
    rows: list[tuple[str, str, str, str]] = []
    used: set[str] = set()
    missing = 0

    for track in tracks:
        artist = (track.get("artist") or "Artiste inconnu").strip()
        title = (track.get("title") or "Sans titre").strip()
        album = (track.get("album") or "").strip()
        cover_id = track.get("cover")

        if not cover_id:
            missing += 1
            rows.append((artist, title, album, ""))
            continue

        if cover_id not in covers:
            mime = "image/jpeg"
            try:
                request = urllib.request.Request(
                    f"{BASE}/public/cover/{cover_id}",
                    headers={"Cookie": f"sonora_session={auth}"},
                )
                with urllib.request.urlopen(request, timeout=30) as response:
                    mime = response.headers.get_content_type()
                    data = response.read()
            except OSError as error:
                print(f"! {artist} — {title} : {error}", file=sys.stderr)
                rows.append((artist, title, album, ""))
                continue

            ext = EXTENSIONS.get(mime, ".jpg")
            base = safe(f"{artist} - {album or title}")
            filename = f"{base}{ext}"
            counter = 2
            while filename.lower() in used:
                filename = f"{base} ({counter}){ext}"
                counter += 1
            used.add(filename.lower())
            (DEST / filename).write_bytes(data)
            covers[cover_id] = (filename, mime)
            print(f"  {filename}")

        rows.append((artist, title, album, covers[cover_id][0]))

    with (DEST / "index.csv").open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle, delimiter=";")
        writer.writerow(["Artiste", "Titre", "Album", "Pochette"])
        writer.writerows(rows)

    print()
    print(f"Pochettes uniques : {len(covers)}")
    print(f"Morceaux sans pochette : {missing}")
    print(f"Dossier : {DEST}")


if __name__ == "__main__":
    main()
