#!/usr/bin/env python3
"""Intègre les pochettes trouvées dans les MP3, avec sauvegarde préalable.

Pour chaque morceau listé dans « Sonora - Pochettes manquantes/rapport.csv » :
  - copie l'original dans ~/.local/share/sonora/backups/pochettes-<date>/ ;
  - écrit la pochette et les tags Artiste / Titre / Album via ffmpeg, sans
    réencoder l'audio (copie du flux) ;
  - vérifie que le fichier final est lisible et a la même durée.

Aucun fichier n'est remplacé si la vérification échoue.
"""

from __future__ import annotations

import csv
import json
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.parse
import urllib.request
from difflib import SequenceMatcher
from pathlib import Path

MUSIC = Path.home() / "Musique"
COVERS = Path.home() / "Images" / "Sonora - Pochettes manquantes"
REPORT = COVERS / "rapport.csv"
BACKUP = Path.home() / ".local" / "share" / "sonora" / "backups" / f"pochettes-{time.strftime('%Y%m%d-%H%M')}"


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c)).casefold()
    text = "".join(c if c.isalnum() else " " for c in text)
    return " ".join(text.split())


def probe(path: Path) -> dict:
    result = subprocess.run(
        [
            "ffprobe", "-v", "error", "-print_format", "json",
            "-show_format", "-show_streams", str(path),
        ],
        capture_output=True, text=True, check=True,
    )
    return json.loads(result.stdout)


def album_for(artist: str, title: str) -> str:
    query = urllib.parse.quote(f"{artist} {title}")
    request = urllib.request.Request(
        f"https://api.deezer.com/search?q={query}&limit=6",
        headers={"User-Agent": "Sonora/0.1"},
    )
    try:
        data = json.loads(urllib.request.urlopen(request, timeout=25).read())
    except OSError:
        return ""
    best, best_score = "", 0.0
    for item in data.get("data") or []:
        found_artist = (item.get("artist") or {}).get("name", "")
        found_title = item.get("title", "")
        if normalize(found_artist) != normalize(artist):
            continue
        score = SequenceMatcher(None, normalize(found_title), normalize(title)).ratio()
        if score > best_score:
            best_score = score
            best = (item.get("album") or {}).get("title", "")
    return best


def main() -> None:
    if not REPORT.exists():
        sys.exit(f"Rapport introuvable : {REPORT}")

    rows = list(csv.DictReader(REPORT.open(encoding="utf-8-sig"), delimiter=";"))
    BACKUP.mkdir(parents=True, exist_ok=True)

    done = skipped = failed = 0
    # Le dossier temporaire doit être sur le même disque que la musique pour
    # que le remplacement atomique (os.replace) fonctionne.
    with tempfile.TemporaryDirectory(prefix=".sonora-covers-", dir=MUSIC) as tmp:
        temp = Path(tmp)
        for index, row in enumerate(rows, 1):
            raw = row["Fichier d'origine"]
            artist = row["Artiste trouvé"].strip()
            title = row["Titre trouvé"].strip()
            cover_name = row["Pochette"].strip()
            source = MUSIC / f"{raw}.mp3"
            cover = COVERS / cover_name

            if not source.exists() or not cover.exists() or not artist or not title:
                print(f"[{index:02d}/{len(rows)}] ⏭  {raw} (données incomplètes)")
                skipped += 1
                continue

            before = probe(source)
            audio_before = next(
                (s for s in before.get("streams", []) if s.get("codec_type") == "audio"), None
            )
            if not audio_before:
                print(f"[{index:02d}/{len(rows)}] ✗ {raw} (pas de flux audio)")
                failed += 1
                continue

            album = album_for(artist, title)
            output = temp / source.name
            command = [
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-i", str(source), "-i", str(cover),
                "-map", "0:a", "-map", "1:v",
                "-c", "copy", "-id3v2_version", "3",
                "-disposition:v", "attached_pic",
                "-metadata", f"title={title}",
                "-metadata", f"artist={artist}",
                "-metadata", f"album_artist={artist}",
                "-metadata:s:v", "title=Album cover",
                "-metadata:s:v", "comment=Cover (front)",
            ]
            if album:
                command += ["-metadata", f"album={album}"]
            command.append(str(output))

            try:
                subprocess.run(command, check=True, capture_output=True)
                after = probe(output)
            except (subprocess.CalledProcessError, OSError) as error:
                print(f"[{index:02d}/{len(rows)}] ✗ {raw} (ffmpeg : {error})")
                failed += 1
                continue

            duration_before = float(before.get("format", {}).get("duration") or 0)
            duration_after = float(after.get("format", {}).get("duration") or 0)
            has_cover = any(s.get("codec_type") == "video" for s in after.get("streams", []))
            if not has_cover or abs(duration_before - duration_after) > 1.5:
                print(f"[{index:02d}/{len(rows)}] ✗ {raw} (vérification échouée)")
                failed += 1
                continue

            backup = BACKUP / source.name
            if not backup.exists():
                shutil.copy2(source, backup)
            output.replace(source)
            done += 1
            print(f"[{index:02d}/{len(rows)}] ✓ {artist} — {title}" + (f" ({album})" if album else ""))

    print()
    print(f"Intégrés : {done} · ignorés : {skipped} · échecs : {failed}")
    print(f"Sauvegarde : {BACKUP}")
    if done and failed:
        print("Relance le scan dans le centre de contrôle pour voir les pochettes.")


if __name__ == "__main__":
    main()
