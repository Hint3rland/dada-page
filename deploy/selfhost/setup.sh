#!/bin/sh
# Writes .env from your answers, then starts Dada Page.
set -e
cd "$(dirname "$0")"
if [ -f .env ]; then
  echo ".env already exists. Edit it, then run: docker compose up -d"
  exit 0
fi
printf "App address (e.g. pages.example.com): "; read -r domain
printf "Separate content domain (e.g. example-pages.com): "; read -r content
printf "Owner email: "; read -r email
secret=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
cat > .env <<ENV
DADA_DOMAIN=$domain
DADA_CONTENT_DOMAIN=$content
DADA_OWNER_EMAIL=$email
DADA_INTERNAL_SECRET=$secret
ENV
chmod 600 .env
# Use the latest published release when there is one (ready-made images), else build from this folder.
latest=$(curl -fsSL https://api.github.com/repos/${DADA_UPDATE_REPO:-Hint3rland/dada-page}/releases/latest 2>/dev/null \
  | sed -n 's/.*"tag_name": *"\(v[0-9][0-9.]*\)".*/\1/p' | head -1 || true)
if [ -n "$latest" ]; then
  printf 'DADA_VERSION=%s\nARTIFACT_SERVER_IMAGE=ghcr.io/hint3rland/dada-pages-library:%s\n' "$latest" "$latest" >> .env
  echo "Installing Dada Page $latest"
  docker compose pull --quiet && docker compose up -d --no-build
else
  docker compose up -d --build
fi
echo
echo "Starting. Your first-access link (open it to create the owner account):"
for i in $(seq 1 60); do
  link=$(docker compose logs core 2>/dev/null | grep -o "https://[^ ]*/id/setup/[A-Za-z0-9_-]*" | tail -1)
  if [ -n "$link" ]; then
    echo "  $link"
    echo
    printf "Allow backups and updates from the settings page? It adds one line to this server's crontab. [Y/n] "
    read -r cron || cron=n
    case $cron in [nN]*) echo "Later: ./update.sh --install-cron" ;; *) ./update.sh --install-cron || echo "Later: ./update.sh --install-cron" ;; esac
    exit 0
  fi
  sleep 2
done
echo "  Not ready yet. Later, run: docker compose logs core | grep \"Premier accès\""
