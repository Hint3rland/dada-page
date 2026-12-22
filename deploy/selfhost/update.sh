#!/bin/sh
# Update Dada Page to a newer release. A backup is always taken first, and if the new version does not
# start, the previous one is put back by itself.
#
#   ./update.sh                  update to the latest release now
#   ./update.sh v1.4.0           update (or go back) to that release
#   ./update.sh --check          only say whether a newer release exists
#   ./update.sh --rollback       go back to the version that ran before the last update
#   ./update.sh --install-cron   run "--cron" every 5 minutes (needed for the button in the admin page,
#                                nightly backups and nightly automatic updates)
#   ./update.sh --cron           what cron runs: tells core the updater is there, carries out the
#                                "Mettre à jour maintenant" button, the nightly backup to Google Drive
#                                and the nightly update when they are on
#
# Settings (in .env, all optional):
#   DADA_UPDATE_REPO=Hint3rland/dada-page     where releases are published
#   DADA_IMAGE_PREFIX=ghcr.io/hint3rland/dada-pages
#   DADA_BACKUP_HOUR=3                        hour of the nightly backup, server time
#   DADA_AUTO_UPDATE_HOUR=4                   hour of the nightly update, server time
#
# The data is not touched by going back to an older version. If a new version changed the data and you
# need to undo that too, restore the backup the update made (backups/, newest file).
set -eu
cd "$(dirname "$0")"
here=$(pwd)

[ -f .env ] || { echo "No .env here: install first with ./setup.sh" >&2; exit 1; }

env_get() { sed -n "s/^$1=//p" .env | tail -1 | sed 's/^"\(.*\)"$/\1/; s/^'"'"'\(.*\)'"'"'$/\1/'; }
env_set() {
  tmp=$(mktemp "$here/.env.XXXXXX")
  awk -v k="$1" -v v="$2" 'BEGIN{done=0} $0 ~ "^"k"=" {print k"="v; done=1; next} {print} END{if(!done) print k"="v}' .env > "$tmp"
  chmod 600 "$tmp"; mv "$tmp" .env
}
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

repo=$(env_get DADA_UPDATE_REPO); repo=${repo:-Hint3rland/dada-page}
prefix=$(env_get DADA_IMAGE_PREFIX); prefix=${prefix:-ghcr.io/hint3rland/dada-pages}
current=$(env_get DADA_VERSION); current=${current:-dev}

# Keep the optional services (agents, write) that are running now.
running=$(docker compose ps --services --status running 2>/dev/null || true)
profiles=$(env_get COMPOSE_PROFILES)
echo "$running" | grep -qx connector && profiles="${profiles:+$profiles,}agents"
echo "$running" | grep -qx write && profiles="${profiles:+$profiles,}write"
[ -n "$profiles" ] && export COMPOSE_PROFILES="$profiles"

# ---- talking to core, through files in its data volume ----
core_up() { echo "$running" | grep -qx core; }
core_write() { core_up && docker compose exec -T core sh -c "mkdir -p /data/update && cat > /data/update/$1.tmp && mv /data/update/$1.tmp /data/update/$1" || true; }
core_read() { core_up && docker compose exec -T core sh -c "cat /data/update/$1 2>/dev/null" || true; }
core_rm() { core_up && docker compose exec -T core rm -f "/data/update/$1" || true; }
status() { # state version message
  printf '{"state":"%s","version":"%s","from":"%s","at":"%s","message":"%s"}\n' "$1" "$2" "$current" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$3" | core_write status.json
}

latest_release() {
  curl -fsSL -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$repo/releases/latest" 2>/dev/null \
    | sed -n 's/.*"tag_name": *"\(v[0-9][0-9.]*\)".*/\1/p' | head -1
}
is_newer() { # is $1 newer than $2?
  [ "$2" = "dev" ] && return 1
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sed 's/^v//' | sort -V | tail -1)" = "$(echo "$1" | sed 's/^v//')" ]
}

healthy() { # waits up to 3 minutes for core and the library
  i=0
  while [ $i -lt 90 ]; do
    ok=$(docker compose ps --format '{{.Service}} {{.Health}}' 2>/dev/null | grep -cE '^(core|artifact-server) healthy$' || true)
    [ "$ok" -ge 2 ] && return 0
    sleep 2; i=$((i + 1))
  done
  return 1
}

update_to() {
  target=$1
  case "$target" in v[0-9]*.[0-9]*.[0-9]*) ;; *) echo "Not a release version: $target" >&2; exit 1 ;; esac
  [ "$target" = "$current" ] && { log "Already on $target."; return 0; }
  lock="$here/.update.lock"
  mkdir "$lock" 2>/dev/null || { log "Another update is running ($lock). Remove it if that is not true."; exit 1; }
  trap 'rm -rf "$lock"' EXIT

  log "Updating Dada Page: $current -> $target"
  status running "$target" "Sauvegarde puis mise à jour."

  log "1/4 Backup"
  if ! ./backup.sh; then
    status failed "$target" "La sauvegarde a échoué : rien n'a été changé."
    log "Backup failed: nothing was changed."; exit 1
  fi

  cp .env .env.before-update && chmod 600 .env.before-update
  env_set DADA_PREVIOUS_VERSION "$current"
  env_set DADA_VERSION "$target"
  env_set ARTIFACT_SERVER_IMAGE "$prefix-library:$target"

  log "2/4 Download the new images"
  if ! docker compose pull --quiet; then
    mv .env.before-update .env
    status failed "$target" "Impossible de télécharger les images de cette version : rien n'a été changé."
    log "Pull failed: nothing was changed. (Private images? docker login ghcr.io)"; exit 1
  fi

  log "3/4 Restart on the new version"
  docker compose up -d --no-build --remove-orphans
  running=$(docker compose ps --services --status running 2>/dev/null || true)

  log "4/4 Health check"
  if healthy; then
    rm -f .env.before-update
    status done "$target" ""
    current=$target
    docker image prune -f >/dev/null 2>&1 || true
    log "Done: Dada Page $target is running."
  else
    log "The new version did not start. Going back."
    previous=$current
    mv .env.before-update .env
    docker compose up -d --no-build --remove-orphans || true
    running=$(docker compose ps --services --status running 2>/dev/null || true)
    healthy || log "The previous version is not healthy either: see docker compose logs"
    current=$previous
    status failed "$target" "La nouvelle version n'a pas démarré. Sauvegarde : $(ls -1t backups/dada-*.tar.gz | head -1)."
    exit 1
  fi
}

# A backup is due: an admin asked for one, or it is time for the nightly one (Réglages > Outils reliés).
backup_due() {
  if [ -n "$(core_read backup-request)" ]; then core_rm backup-request; return 0; fi
  [ "$(core_read backup-auto | tr -d '[:space:]')" = "on" ] || return 1
  # Someone already runs backup.sh from cron for this folder: once a night is enough.
  crontab -l 2>/dev/null | grep -v '^[[:space:]]*#' | grep -F "$here" | grep -q 'backup\.sh' && return 1
  hour=$(env_get DADA_BACKUP_HOUR); hour=${hour:-3}
  now=$(date +%H | sed 's/^0//')
  [ "$now" -ge "$hour" ] || return 1
  [ "$(cat .backup-last-auto 2>/dev/null || true)" = "$(date +%F)" ] && return 1
  date +%F > .backup-last-auto
}

case "${1:-}" in
  --check)
    latest=$(latest_release)
    [ -n "$latest" ] || { echo "No release found for $repo."; exit 0; }
    if is_newer "$latest" "$current"; then echo "New version: $latest (this install: $current). Run ./update.sh"
    else echo "Up to date ($current; latest $latest)."; fi
    ;;
  --rollback)
    previous=$(env_get DADA_PREVIOUS_VERSION)
    [ -n "$previous" ] && [ "$previous" != "dev" ] || { echo "No previous release recorded." >&2; exit 1; }
    update_to "$previous"
    ;;
  --install-cron)
    line="*/5 * * * * cd $here && ./update.sh --cron >> $here/backups/update.log 2>&1"
    mkdir -p backups
    (crontab -l 2>/dev/null | grep -v 'update.sh --cron'; echo "$line") | crontab -
    echo "Installed: $line"
    echo "The admin page (Mises à jour) now shows the update button and the nightly option within 5 minutes."
    ;;
  --cron)
    core_up || exit 0
    date +%s | core_write heartbeat
    # A move to the hosted offer that an owner started (Réglages > Avancé).
    ./move.sh --cron || log "The move stopped: see Réglages > Avancé."
    # 1. Someone pressed "Mettre à jour maintenant".
    request=$(core_read request.json)
    if [ -n "$request" ]; then
      core_rm request.json
      target=$(echo "$request" | sed -n 's/.*"version":"\(v[0-9][0-9.]*\)".*/\1/p')
      [ -n "$target" ] && update_to "$target"
      exit 0
    fi
    # 2. The backup, and room made once its copy on the Drive is checked.
    ./backup.sh --tidy || true
    if backup_due; then ./backup.sh || log "The backup failed: see Réglages > Outils reliés."; fi
    # 3. Nightly update, when an admin turned it on.
    auto=$(core_read auto | tr -d '[:space:]'); [ -n "$auto" ] || auto=$(env_get DADA_AUTO_UPDATE)
    [ "$auto" = "on" ] || exit 0
    hour=$(env_get DADA_AUTO_UPDATE_HOUR); hour=${hour:-4}
    [ "$(date +%H | sed 's/^0//')" = "$hour" ] || exit 0
    today=$(date +%F)
    [ "$(cat .update-last-auto 2>/dev/null || true)" = "$today" ] && exit 0
    echo "$today" > .update-last-auto
    latest=$(latest_release)
    [ -n "$latest" ] && is_newer "$latest" "$current" && update_to "$latest"
    exit 0
    ;;
  -h|--help)
    sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  "")
    latest=$(latest_release)
    [ -n "$latest" ] || { echo "No release found for $repo (is the repository public?)." >&2; exit 1; }
    if [ "$current" != "dev" ] && ! is_newer "$latest" "$current"; then echo "Already up to date ($current)."; exit 0; fi
    update_to "$latest"
    ;;
  *)
    update_to "$1"
    ;;
esac
