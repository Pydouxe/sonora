#!/usr/bin/env bash
# Recompile l'APK Android de Sonora (JDK 21 + Android SDK 36).
#
# Adresse du serveur :
#   ./build-android.sh https://sonora.ton-tailnet.ts.net/
#   SONORA_URL=https://... ./build-android.sh
#   ou renseigne SONORA_URL dans apps/mobile/.env.local (ignoré par git)
set -euo pipefail
cd "$(dirname "$0")"

if [ -f .env.local ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env.local
  set +a
fi
export SONORA_URL="${1:-${SONORA_URL:-http://127.0.0.1:8080/}}"

export JAVA_HOME="${JAVA_HOME:-$HOME/.local/share/sonora-build/jdk21}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/.local/share/sonora-build/sdk}"

echo "Adresse utilisée : $SONORA_URL"
npm install --no-audit --no-fund
npx cap sync android
mkdir -p dist
(cd android && ./gradlew assembleDebug --no-daemon)
cp android/app/build/outputs/apk/debug/app-debug.apk dist/Sonora-1.0.0-android-debug.apk
echo "APK prêt : $(pwd)/dist/Sonora-1.0.0-android-debug.apk"
