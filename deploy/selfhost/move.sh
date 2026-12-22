#!/bin/sh
# Move a whole Dada Page: projects, pages, versions, comments, media and people.
# The place it leaves is never changed. An owner starts everything in Réglages > Avancé.
#
#   To the hosted offer
#     ./move.sh send                 make the archive and send it to the organisation chosen in Réglages > Avancé
#     ./move.sh redirect             then: old links lead to the new address
#     ./move.sh redirect off         undo that
#   From the hosted offer, on this server (after ./setup.sh)
#     ./move.sh receive '<code>'     fetch the archive and put it here; this install must be empty
#     ./move.sh receive '<code>' --replace     even if it is not (a backup is made first)
#     ./move.sh access person@example.com      a one-time link to choose a password, without e-mail set up
#
#   ./move.sh --cron                 what update.sh --cron runs: carries out what an owner asked in Réglages > Avancé
set -eu
cd "$(dirname "$0")"
[ -f .env ] || { echo "No .env here: install first with ./setup.sh" >&2; exit 1; }
here=$(pwd)
env_get() { sed -n "s/^$1=//p" .env | tail -1 | tr -d "\"'"; }
# Which install is this? The one started from this folder, as in backup.sh: never another one on the same server.
project=${COMPOSE_PROJECT_NAME:-$(env_get COMPOSE_PROJECT_NAME)}
[ -n "$project" ] || project=$(docker ps --filter label=com.docker.compose.service=core \
  --format '{{.Label "com.docker.compose.project"}} {{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null \
  | awk -v a="$here" -v b="$(pwd -P)" '{ p = $1; sub(/^[^ ]+ /, ""); if ($0 == a || $0 == b) { print p; exit } }')
project=${project:-dada-pages}
export COMPOSE_PROJECT_NAME="$project"
env_set() {
  tmp=$(mktemp ".env.XXXXXX")
  awk -v k="$1" -v v="$2" 'BEGIN{done=0} $0 ~ "^"k"=" {print k"="v; done=1; next} {print} END{if(!done) print k"="v}' .env > "$tmp"
  chmod 600 "$tmp"; mv "$tmp" .env
}
# The core this install runs, whatever its image is called (an own build may have another name), else the one it would start.
core_image=$(docker compose images -q core 2>/dev/null | head -1)
[ -n "$core_image" ] || core_image=$(docker compose config --images 2>/dev/null | grep -E -- '[-/]core:' | head -1)
[ -n "$core_image" ] || { echo "No core image found: start Dada Page first (docker compose up -d)." >&2; exit 1; }
# The commands of core/src/move-cli.ts, on this install's data.
cli() { docker run --rm -v "${project}_core-data:/data" ${extra:-} -e DADA_DATA_DIR=/data -e "DADA_PUBLIC_URL=https://$(env_get DADA_DOMAIN)" --entrypoint node "$core_image" --disable-warning=ExperimentalWarning --import tsx src/move-cli.ts "$@"; }
work="$PWD/backups/move"

lock() {
  mkdir -p backups
  mkdir backups/.move.lock 2>/dev/null || { echo "A move is already running (backups/.move.lock). Remove that folder if it is not true." >&2; exit 1; }
  trap 'rm -rf backups/.move.lock "$work"' EXIT
  trap 'exit 130' INT TERM
  mkdir -p "$work"; chmod 755 "$work"
}

send() {
  set -- $(cli sending)
  case "$1" in requested | failed | backup | sending) ;; *) echo "Nothing to send. An owner starts it in Réglages > Avancé." >&2; exit 1 ;; esac
  lock
  version=$(env_get DADA_VERSION)
  # Ask first: making the archive takes a while (about 10 minutes for 15 GB).
  extra="${MOVE_DOCKER_ARGS:-}"
  cli ready "${version:-dev}"
  extra=""
  cli state backup
  # The archive says where it comes from, and nothing secret from .env.
  { grep -E '^(DADA_DOMAIN|DADA_CONTENT_DOMAIN|DADA_VERSION)=' .env; } > "$work/env"
  if ! BACKUP_DIR="$work" BACKUP_ENV_FILE="$work/env" BACKUP_KEEP=1 BACKUP_RCLONE_REMOTE= BACKUP_REPORT=off ./backup.sh; then
    cli state failed "La sauvegarde a échoué. Vérifie la place libre sur le serveur."
    exit 1
  fi
  file=$(ls -1t "$work"/dada-*.tar.gz | head -1)
  # Read by the container's own user, which deletes it as soon as it has arrived.
  docker run --rm --user 0 -v "$work:/w" --entrypoint chown "$core_image" 1000 /w "/w/$(basename "$file")"
  extra="-v $work:/move ${MOVE_DOCKER_ARGS:-}"
  cli send "/move/$(basename "$file")" "${version:-dev}"
}

redirect() {
  if [ "${1:-}" = off ]; then
    env_set DADA_MOVED off
    docker compose up -d --no-build caddy
    cli redirected off
    echo "This address answers again by itself."
    return
  fi
  set -- $(cli sending)
  [ "$1" = done ] || { echo "Nothing moved from here yet." >&2; exit 1; }
  env_set DADA_MOVED_DOMAIN "$3"; env_set DADA_MOVED_CONTENT "$4"; env_set DADA_MOVED on
  docker compose up -d --no-build caddy
  cli redirected on
  echo "Old links now lead to https://$3"
}

receive() {
  [ -n "${1:-}" ] || { echo "Usage: ./move.sh receive '<code>'" >&2; exit 2; }
  if [ "${2:-}" != --replace ] && ! cli empty; then
    echo "This Dada Page already has content. Add --replace to put the archive in its place (a backup is made first)." >&2; exit 1
  fi
  lock
  docker run --rm --user 0 -v "$work:/w" --entrypoint chown "$core_image" 1000 /w
  extra="-v $work:/move ${MOVE_DOCKER_ARGS:-}"
  echo "Fetching the archive"
  cli fetch "$1" /move/in.tar.gz
  extra=""
  ./restore.sh "$work/in.tar.gz"
  echo
  if [ -n "$(env_get DADA_MAIL_TRANSPORT)$(env_get SMTP_URL)$(env_get RESEND_API_KEY)" ]; then
    echo "Everyone signs in as before, with a code by e-mail."
  else
    echo "No e-mail is set up here. Each person needs a link to choose a password. For the owners:"
    cli owners | while read -r email; do echo "  $email  $(cli access "$email" < /dev/null)"; done
    echo "For anyone else: ./move.sh access person@example.com"
  fi
}

case "${1:-}" in
  send) send ;;
  receive) receive "${2:-}" "${3:-}" ;;
  redirect) redirect "${2:-}" ;;
  access) cli access "${2:-}" ;;
  --cron)
    # An install from before this script has no such command in its core: nothing to do there.
    state=$(cli sending 2>/dev/null) || exit 0
    case "$state" in
      requested*) send ;;
      "done requested "*) redirect ;;
    esac
    ;;
  *) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
