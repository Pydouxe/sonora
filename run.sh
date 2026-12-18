#!/usr/bin/env bash
# Lance Sonora.
#
#   ./run.sh                  démarre le serveur
#   ./run.sh --demo           démarre avec la bibliothèque de démonstration
#   ./run.sh --tunnel         démarre le serveur + un accès distant HTTPS gratuit
#                             (Cloudflare Tunnel, URL *.trycloudflare.com)
#
# Toutes les autres options sont transmises au binaire sonora.
set -euo pipefail
cd "$(dirname "$0")"

BIN=./target/release/sonora
DEMO=()
TUNNEL=0
ARGS=()

for arg in "$@"; do
  case "$arg" in
    --demo) DEMO=(--music "$(pwd)/demo") ;;
    --tunnel) TUNNEL=1 ;;
    *) ARGS+=("$arg") ;;
  esac
done

if [[ ! -x "$BIN" ]]; then
  echo "Compilation de Sonora (première fois)…"
  cargo build --release
fi

# Port utilisé par le serveur (pour le tunnel).
PORT=8080
for ((i = 0; i < ${#ARGS[@]}; i++)); do
  case "${ARGS[$i]}" in
    -p | --port)
      if [[ $((i + 1)) -lt ${#ARGS[@]} ]]; then
        PORT="${ARGS[$((i + 1))]}"
      fi
      ;;
    --port=*) PORT="${ARGS[$i]#--port=}" ;;
  esac
done

if [[ "$TUNNEL" -eq 0 ]]; then
  exec "$BIN" "${DEMO[@]}" "${ARGS[@]}"
fi

# ----------------------------------------------------------
# Accès distant : Cloudflare Tunnel (gratuit, HTTPS)
# ----------------------------------------------------------

mkdir -p bin
CLOUDFLARED="$(command -v cloudflared || true)"
if [[ -z "$CLOUDFLARED" ]]; then
  CLOUDFLARED="$(pwd)/bin/cloudflared"
fi

if [[ ! -x "$CLOUDFLARED" ]]; then
  case "$(uname -m)" in
    x86_64 | amd64) ARCH=amd64 ;;
    aarch64 | arm64) ARCH=arm64 ;;
    armv7l | armv7) ARCH=arm ;;
    *)
      echo "Architecture non reconnue pour cloudflared : $(uname -m)" >&2
      exit 1
      ;;
  esac
  echo "Téléchargement de cloudflared (accès distant gratuit)…"
  URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$ARCH"
  if ! curl -fL --progress-bar -o "$CLOUDFLARED" "$URL"; then
    rm -f "$CLOUDFLARED"
    echo "Téléchargement impossible. Installe cloudflared manuellement :" >&2
    echo "  https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/" >&2
    exit 1
  fi
  chmod +x "$CLOUDFLARED"
fi

TUNNEL_LOG="$(mktemp -t sonora-tunnel.XXXXXX)"
SERVER_LOG="$(mktemp -t sonora-server.XXXXXX)"
SERVER_PID=""
TUNNEL_PID=""

cleanup() {
  [[ -n "$TUNNEL_PID" ]] && kill "$TUNNEL_PID" 2>/dev/null || true
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
  rm -f "$TUNNEL_LOG" "$SERVER_LOG"
}
trap cleanup EXIT INT TERM

echo "Démarrage de Sonora…"
"$BIN" "${DEMO[@]}" "${ARGS[@]}" >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 60); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    cat "$SERVER_LOG" >&2
    exit 1
  fi
  sleep 0.5
done

# Le journal du serveur contient le mot de passe : on l'affiche.
cat "$SERVER_LOG"

echo "Ouverture du tunnel Cloudflare…"
"$CLOUDFLARED" tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >"$TUNNEL_LOG" 2>&1 &
TUNNEL_PID=$!

PUBLIC_URL=""
for _ in $(seq 1 120); do
  PUBLIC_URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -n1 || true)"
  [[ -n "$PUBLIC_URL" ]] && break
  if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then
    echo "Le tunnel s'est arrêté :" >&2
    tail -n 20 "$TUNNEL_LOG" >&2
    exit 1
  fi
  sleep 0.5
done

if [[ -z "$PUBLIC_URL" ]]; then
  echo "URL publique introuvable. Journaux du tunnel :" >&2
  tail -n 30 "$TUNNEL_LOG" >&2
  exit 1
fi

echo
echo "  ─────────────────────────────────────────────"
echo "  Accès distant (hors Wi-Fi, 4G/5G) :"
echo "  $PUBLIC_URL"
echo
echo "  Ouvre cette adresse dans Safari sur l'iPhone."
echo "  Le mot de passe est celui affiché ci-dessus."
echo "  ⚠ L'adresse change à chaque redémarrage de --tunnel."
echo "  ─────────────────────────────────────────────"
echo

# Attendre l'arrêt de l'un des deux processus.
while kill -0 "$SERVER_PID" 2>/dev/null && kill -0 "$TUNNEL_PID" 2>/dev/null; do
  sleep 2
done
