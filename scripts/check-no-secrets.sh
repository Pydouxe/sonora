#!/usr/bin/env bash
# Vérifie que le dépôt ne contient ni secrets ni fichiers locaux avant publication.
#
# Usage :
#   ./scripts/check-no-secrets.sh
#   ./scripts/check-no-secrets.sh taile12345 mon-pseudo https://mon-adresse.ts.net
#
# Les arguments sont des termes personnels à rechercher dans les fichiers suivis.
set -euo pipefail
cd "$(dirname "$0")/.."

fail=0

# 1. Fichiers qui ne doivent jamais être versionnés.
forbidden="$(git ls-files | grep -Ei \
  '(^|/)(\.env(\.local)?|password|admin-password|userdata\.json|control\.json|control\.log|config\.json|.*\.apk|.*\.AppImage|cloudflared)$' \
  || true)"
if [ -n "$forbidden" ]; then
  echo "ERREUR — fichiers sensibles ou générés indexés :"
  echo "$forbidden" | sed 's/^/  /'
  fail=1
fi

# 2. Termes personnels passés en argument.
if [ "$#" -gt 0 ]; then
  mapfile -d '' files < <(git ls-files -z)
  for term in "$@"; do
    hits="$(grep -nIF -- "$term" "${files[@]}" 2>/dev/null || true)"
    if [ -n "$hits" ]; then
      echo "ERREUR — « $term » apparaît dans :"
      echo "$hits" | sed 's/^/  /'
      fail=1
    fi
  done
fi

if [ "$fail" -eq 0 ]; then
  echo "OK — aucun secret ni terme personnel détecté dans les fichiers suivis."
fi
exit "$fail"
