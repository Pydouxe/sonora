#!/usr/bin/env bash
# Sonora — adresse fixe gratuite via Tailscale Funnel.
#
# Ce script installe un démon Tailscale « en espace utilisateur » (aucun sudo),
# connecte la machine à ton compte Tailscale puis publie Sonora sur une adresse
# HTTPS stable du type https://sonora.ton-tailnet.ts.net.
#
# Lancement :  ./funnel.sh [port]
# Le port par défaut est 8080 (celui du centre de contrôle).

set -euo pipefail

PORT="${1:-8080}"
PROJECT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/sonora/tailscale"
RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
SOCKET="$RUNTIME_DIR/sonora-tailscaled.sock"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT="$UNIT_DIR/sonora-tailscaled.service"
TS=(tailscale --socket="$SOCKET")

mkdir -p "$STATE_DIR" "$UNIT_DIR"

if ! command -v tailscale >/dev/null || ! command -v tailscaled >/dev/null; then
    echo "Tailscale n'est pas installé. Installe-le d'abord :"
    echo "  https://tailscale.com/download/linux"
    exit 1
fi

echo "== Sonora · adresse fixe (Tailscale Funnel) =="
echo

# 1. Démon utilisateur, démarré automatiquement à chaque session.
cat >"$UNIT" <<EOF
[Unit]
Description=Sonora · Tailscale pour l'adresse fixe
After=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/tailscaled --tun=userspace-networking --state="$STATE_DIR/tailscaled.state" --socket="$SOCKET" --port=0 --socks5-server=127.0.0.1:1055
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now sonora-tailscaled.service >/dev/null 2>&1 || {
    echo "Impossible de démarrer le service utilisateur. Essaie :"
    echo "  systemctl --user status sonora-tailscaled.service"
    exit 1
}

for _ in $(seq 1 20); do
    if "${TS[@]}" status >/dev/null 2>&1; then
        break
    fi
    sleep 0.5
done

# 2. Connexion au compte Tailscale (une seule fois).
if "${TS[@]}" status 2>&1 | grep -qi "logged out"; then
    echo "Connexion à Tailscale nécessaire."
    echo "Une page va s'ouvrir : connecte-toi (Google, GitHub, Microsoft…) puis"
    echo "autorise cette machine. Reviens ensuite dans ce terminal."
    echo
    "${TS[@]}" up --hostname=sonora --accept-dns=false --accept-routes=false \
        >"$STATE_DIR/login.log" 2>&1 &
    UP_PID=$!
    LOGIN_URL=""
    for _ in $(seq 1 60); do
        LOGIN_URL=$(grep -Eo 'https://login\.tailscale\.com/[^[:space:]]+' "$STATE_DIR/login.log" | head -1 || true)
        if [ -n "$LOGIN_URL" ]; then
            break
        fi
        sleep 1
    done
    if [ -n "$LOGIN_URL" ]; then
        echo "Lien de connexion : $LOGIN_URL"
        xdg-open "$LOGIN_URL" >/dev/null 2>&1 || true
    else
        echo "Ouvre le lien affiché ci-dessous dans ton navigateur :"
        cat "$STATE_DIR/login.log"
    fi
    echo
    if ! wait "$UP_PID"; then
        echo "La connexion Tailscale n'a pas abouti. Relance ce script."
        exit 1
    fi
fi

"${TS[@]}" status | head -12
echo

# 3. Publication HTTPS stable.
echo "Activation de Funnel sur le port $PORT…"
if ! "${TS[@]}" funnel --bg "$PORT"; then
    echo
    echo "Funnel n'est pas encore activé sur ton tailnet."
    echo "Ouvre https://login.tailscale.com/admin/settings/features , active"
    echo "« Funnel », puis relance ce script."
    exit 1
fi

echo
echo "Adresse fixe Sonora :"
"${TS[@]}" funnel status
echo
echo "Cette adresse ne change plus, même hors du Wi-Fi ou après un redémarrage."
echo "Le démon Tailscale redémarre tout seul avec ta session."
