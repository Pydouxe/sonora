#!/usr/bin/env python3
"""Récupère les photos de profil des artistes de la bibliothèque Sonora.

Utilise l'API publique Deezer (sans clé ni compte). Les photos sont enregistrées
dans `~/.config/sonora/artist-images/<slug>.jpg`, puis le serveur est rescanné.

Usage :
    ./scripts/fetch-artist-images.py                # tous les artistes
    ./scripts/fetch-artist-images.py --force        # retélécharge les photos
    ./scripts/fetch-artist-images.py HLD 1PLIKÉ140  # seulement certains artistes
"""

from __future__ import annotations

import json
import re
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:8080"
CONFIG_DIR = Path.home() / ".config" / "sonora"

# Noms composés pour lesquels on cherche la photo d'un artiste en particulier.
ALIASES = {
    "DVGZ & HLD": "DVGZ",
}


def slug(name: str) -> str:
    """Doit rester identique à `artist_slug()` dans src/main.rs."""
    text = unicodedata.normalize("NFKD", name)
    text = text.encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


def normalize(text: str) -> str:
    return slug(text)


def request(url: str, cookie: str | None = None, method: str = "GET") -> bytes:
    headers = {"User-Agent": "Sonora/0.1"}
    if cookie:
        headers["Cookie"] = f"sonora_session={cookie}"
    req = urllib.request.Request(url, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as response:
        return response.read()


def deezer_json(url: str) -> dict:
    return json.loads(request(url).decode("utf-8"))


def session_cookie(config_dir: Path) -> str:
    sessions_path = config_dir / "sessions.json"
    try:
        data = json.loads(sessions_path.read_text())
        sessions = data.get("sessions") or []
        if sessions:
            first = sessions[0]
            return first if isinstance(first, str) else first["token"]
    except (OSError, ValueError, KeyError):
        pass
    sys.exit("Aucune session Sonora : ouvre le site et connecte-toi d'abord.")


def library_artists(base: str, cookie: str) -> list[str]:
    data = json.loads(request(f"{base}/api/library", cookie=cookie))
    return [a["name"] for a in data.get("artists", [])]


def find_artist(name: str) -> tuple[dict, str] | None:
    query = ALIASES.get(name, name)
    data = deezer_json(
        "https://api.deezer.com/search/artist?"
        + urllib.parse.urlencode({"q": query, "limit": 10})
    )
    results = data.get("data") or []
    if not results:
        return None
    for artist in results:
        if normalize(artist.get("name", "")) == normalize(query):
            return artist, query
    return results[0], query


def download_picture(url: str) -> bytes | None:
    if not url:
        return None
    # Essaie une résolution 1400×1400, puis retombe sur l'URL fournie.
    candidates = [url]
    if "/1000x1000-" in url:
        candidates.insert(0, url.replace("/1000x1000-", "/1400x1400-"))
    for candidate in candidates:
        try:
            data = request(candidate)
            if data:
                return data
        except urllib.error.URLError:
            continue
    return None


def main() -> None:
    args = [a for a in sys.argv[1:]]
    force = "--force" in args
    base = BASE
    config_dir = CONFIG_DIR
    names: list[str] = []
    i = 0
    while i < len(args):
        arg = args[i]
        if arg == "--force":
            pass
        elif arg == "--base" and i + 1 < len(args):
            base = args[i + 1].rstrip("/")
            i += 1
        elif arg == "--config-dir" and i + 1 < len(args):
            config_dir = Path(args[i + 1]).expanduser()
            i += 1
        elif arg.startswith("-"):
            sys.exit(f"Option inconnue : {arg}")
        else:
            names.append(arg)
        i += 1

    cookie = session_cookie(config_dir)
    if not names:
        try:
            names = library_artists(base, cookie)
        except urllib.error.URLError:
            sys.exit(f"Impossible de joindre Sonora sur {base}. Lance le serveur d'abord.")

    out_dir = config_dir / "artist-images"
    out_dir.mkdir(parents=True, exist_ok=True)

    done: dict[str, str] = {}
    for name in names:
        key = slug(name)
        target = out_dir / f"{key}.jpg"
        if target.exists() and not force:
            print(f"= {name} : photo déjà présente ({target.name})")
            continue
        found = find_artist(name)
        if not found:
            print(f"! {name} : aucun artiste trouvé sur Deezer")
            continue
        artist, query = found
        if normalize(artist.get("name", "")) != normalize(query):
            print(f"~ {name} : aucun résultat exact, essai avec « {artist.get('name')} »")
        data = download_picture(artist.get("picture_xl") or "")
        if not data:
            print(f"! {name} : aucune photo disponible pour « {artist.get('name')} »")
            continue
        target.write_bytes(data)
        done[key] = artist.get("name", "")
        print(f"+ {name} -> {artist.get('name')} ({len(data) // 1024} Ko) : {target.name}")
        if ALIASES.get(name) == artist.get("name"):
            done[key] = artist["name"]

    # Certains artistes composés (« DVGZ & HLD ») réutilisent la photo du premier.
    for name, alias in ALIASES.items():
        key = slug(name)
        alias_key = slug(alias)
        if key != alias_key and alias_key in done and not (out_dir / f"{key}.jpg").exists():
            (out_dir / f"{key}.jpg").write_bytes((out_dir / f"{alias_key}.jpg").read_bytes())
            print(f"+ {name} -> photo de {alias} copiée ({key}.jpg)")

    if done:
        try:
            request(f"{base}/api/rescan", cookie=cookie, method="POST")
            print("Bibliothèque rescannée : les photos sont visibles dans Sonora.")
        except urllib.error.URLError as err:
            print(f"Photos enregistrées ; relance le serveur ou POST /api/rescan ({err}).")


if __name__ == "__main__":
    main()
