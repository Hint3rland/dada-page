#!/bin/sh
# Opens a backup sent to Google Drive by Dada Page (Réglages > Outils reliés > Sauvegarde complète).
# Needs only openssl. Asks for the recovery key shown in that card (or reads DADA_BACKUP_KEY).
#
#   ./decrypt-backup.sh dada-20261221-0330.tar.gz.dadaenc     writes dada-20261221-0330.tar.gz next to it
#
# File: "DADAENC1" | IV (16 bytes) | AES-256-CTR(archive) | HMAC-SHA256 of all before (32 bytes).
set -eu
in=${1:?Usage: ./decrypt-backup.sh file.dadaenc}
out=${2:-${in%.dadaenc}}
[ "$out" != "$in" ] || out="$in.tar.gz"
key=${DADA_BACKUP_KEY:-}
if [ -z "$key" ]; then
  printf 'Clé de secours : ' >&2
  stty -echo 2>/dev/null || true; read -r key; stty echo 2>/dev/null || true; echo >&2
fi
echo "$key" | grep -Eq '^[0-9a-fA-F]{64}$' || { echo "La clé doit faire 64 caractères (0-9, a-f)." >&2; exit 1; }
hmac() { openssl dgst -sha256 -mac HMAC -macopt "hexkey:$1" | sed 's/^.*= *//'; }
enc=$(printf enc | hmac "$key")
mac=$(printf mac | hmac "$key")
size=$(wc -c < "$in" | tr -d ' ')
[ "$(head -c 8 "$in")" = "DADAENC1" ] || { echo "Ce n'est pas une sauvegarde chiffrée Dada Page." >&2; exit 1; }
body=$((size - 32))
want=$(head -c "$body" "$in" | hmac "$mac")
got=$(tail -c 32 "$in" | od -An -tx1 | tr -d ' \n')
[ "$want" = "$got" ] || { echo "Clé incorrecte, ou fichier abîmé." >&2; exit 1; }
iv=$(head -c 24 "$in" | tail -c 16 | od -An -tx1 | tr -d ' \n')
head -c "$body" "$in" | tail -c +25 | openssl enc -d -aes-256-ctr -K "$enc" -iv "$iv" > "$out"
chmod 600 "$out"
echo "Ouvert : $out"
