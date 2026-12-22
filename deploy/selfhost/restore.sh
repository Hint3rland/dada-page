#!/bin/sh
# Put a backup back (made by ./backup.sh, or an archive from a hosted organisation).
# What is here now is kept aside until the restored Dada Page answers, and comes back by itself if it does not.
#
#   ./restore.sh backups/dada-20261222-0330.tar.gz
#
# The backup may come from another address: links, page addresses and sign-ins are then rewritten for this one
# (DADA_DOMAIN and DADA_CONTENT_DOMAIN in .env). The settings here (.env) are kept: the archive's are only read
# to know its old address and version.
#
#   RESTORE_MAX_BYTES=…   refuse an archive that would take more than this once open
#   RESTORE_OWNER=…       refuse an archive where this e-mail is not an active owner
#   BACKUP_DIR=…          where the safety backup goes (default ./backups); RESTORE_BACKUP=off: no safety backup
set -eu
archive=${1:-}
[ -f "$archive" ] || { echo "Usage: ./restore.sh <archive.tar.gz>" >&2; exit 2; }
archive="$(cd "$(dirname "$archive")" && pwd)/$(basename "$archive")"
cd "$(dirname "$0")"
here=$(pwd)
env_get() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | tr -d "\"'"; }
# Which install is this? The one started from this folder, as in backup.sh: never another one on the same server.
project=${COMPOSE_PROJECT_NAME:-$(env_get COMPOSE_PROJECT_NAME)}
[ -n "$project" ] || project=$(docker ps --filter label=com.docker.compose.service=core \
  --format '{{.Label "com.docker.compose.project"}} {{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null \
  | awk -v a="$here" -v b="$(pwd -P)" '{ p = $1; sub(/^[^ ]+ /, ""); if ($0 == a || $0 == b) { print p; exit } }')
project=${project:-dada-pages}
export COMPOSE_PROJECT_NAME="$project"
setting() { eval "v=\${$1:-}"; [ -n "$v" ] || v=$(sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | tr -d "\"'"); echo "$v"; }
domain=$(setting DADA_DOMAIN); content=$(setting DADA_CONTENT_DOMAIN); version=$(setting DADA_VERSION)
[ -n "$domain" ] && [ -n "$content" ] || { echo "No DADA_DOMAIN here: install first with ./setup.sh" >&2; exit 1; }
# "…-core:" from the registry, "…/core:" when the images are built on this server.
image() { docker compose --profile agents config --images | grep -E -- "[-/]$1:" | head -1; }
core_image=$(image core); write_image=$(image write)
[ -n "$core_image" ] || { echo "No core image found." >&2; exit 1; }
# In a container with no network, and only the volumes it needs.
box() { docker run --rm --network none --user 0 "$@"; }
volumes="-v ${project}_core-data:/restore/core -v ${project}_library-data:/restore/library -v ${project}_write-data:/restore/write"

echo "1/5 Check the archive"
# Only plain files and folders, in the folders we know, and no bigger than allowed.
box -v "$archive:/in.tar.gz:ro" -e MAX="${RESTORE_MAX_BYTES:-0}" --entrypoint sh "$core_image" -c '
  set -e
  tar -tvzf /in.tar.gz > /tmp/list || { echo "This file is not a readable archive." >&2; exit 1; }
  awk -v max="$MAX" "
    substr(\$0,1,1) != \"-\" && substr(\$0,1,1) != \"d\" { print \"Not a plain file: \" \$0; bad = 1; exit }
    { size += \$3; name = \$6; if (name !~ /^\\.\\/(\$|core\\/|library\\/|write\\/|env\$)/ || name ~ /(^|\\/)\\.\\.(\\/|\$)/) { print \"Unexpected: \" name; bad = 1; exit } }
    END { if (!bad && max + 0 > 0 && size > max + 0) { print \"Too big once open: \" size \" bytes, \" max \" allowed.\"; bad = 1 } exit bad }
  " /tmp/list >&2'
old_env=$(box -v "$archive:/in.tar.gz:ro" --entrypoint tar "$core_image" --occurrence=1 -xzOf /in.tar.gz ./env 2>/dev/null || true)
old() { printf '%s\n' "$old_env" | sed -n "s/^$1=//p" | tail -1 | tr -cd 'A-Za-z0-9._@*+-'; }
old_domain=$(old DADA_DOMAIN); old_content=$(old DADA_CONTENT_DOMAIN); old_version=$(old DADA_VERSION)
[ -n "$old_domain" ] && [ -n "$old_content" ] || { echo "This archive does not say which address it comes from." >&2; exit 1; }
base() { printf '%s' "$1" | sed -n 's/^v\{0,1\}\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p'; }
a=$(base "$old_version"); b=$(base "$version")
if [ -n "$a" ] && [ -n "$b" ]; then
  [ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -1)" = "$b" ] || { echo "The archive comes from $old_version, newer than this install ($version). Update here first: ./update.sh" >&2; exit 1; }
else
  echo "  Version not known on one side (${old_version:-?} -> ${version:-dev}). This install must not be older."
fi

if [ "${RESTORE_BACKUP:-on}" != off ]; then
  echo "2/5 Safety backup of what is here"
  ./backup.sh
else
  echo "2/5 No safety backup (RESTORE_BACKUP=off)"
fi

echo "3/5 Stop, and open the archive"
# The connector and Dada Write only if this install runs them.
if docker compose --profile agents ps -a --services 2>/dev/null | grep -qx connector; then export COMPOSE_PROFILES="${COMPOSE_PROFILES:+$COMPOSE_PROFILES,}agents"; fi
docker compose up --no-start --no-build >/dev/null 2>&1 || true
docker compose stop core artifact-server $(docker compose ps -a --services | grep -xE 'connector|write' || true)
# .before-restore.part: being moved, in or out, so nothing around it may be deleted.
# .before-restore:      everything that was here. What is around it comes from the archive.
undo() {
  box $volumes --entrypoint sh "$core_image" -c '
    for v in core library write; do cd /restore/$v
      rm -rf .old-data
      if [ -d .before-restore ]; then
        find . -mindepth 1 -maxdepth 1 ! -name .before-restore ! -name moves ! -name update -exec rm -rf {} +
        mv .before-restore .before-restore.part
      fi
      [ -d .before-restore.part ] || continue
      find .before-restore.part -mindepth 1 -maxdepth 1 -exec mv {} . \;
      rmdir .before-restore.part
    done'
}
# A restore cut in the middle (power, reboot): first go back to what was here.
undo
back() {
  code=$?
  [ $code -eq 0 ] && return
  trap - EXIT
  echo "The restore did not work. Putting back what was here." >&2
  docker compose stop || true
  undo || echo "It could not be put back: use the safety backup in ${BACKUP_DIR:-backups}." >&2
  docker compose up -d --no-build || true
  exit $code
}
trap back EXIT
trap 'exit 130' INT TERM
# "moves" and "update" are this server's own notes, never taken from an archive.
box $volumes -v "$archive:/in.tar.gz:ro" --entrypoint sh "$core_image" -c '
  set -e
  for v in core library write; do cd /restore/$v
    mkdir .before-restore.part
    find . -mindepth 1 -maxdepth 1 ! -name .before-restore.part ! -name moves ! -name update -exec mv {} .before-restore.part/ \;
    mv .before-restore.part .before-restore
  done
  tar -xzf /in.tar.gz -C /restore --no-same-owner --no-same-permissions --exclude=./env --exclude=./core/moves --exclude=./core/update --exclude="./*/.before-restore*" --exclude="./*/.old-data"
  for v in core library; do find /restore/$v -name .before-restore -prune -o -exec chown -h 1000:1000 {} +; done
  chmod -R go-rwx /restore/library/data/secrets 2>/dev/null || true'

echo "4/5 New address: $old_domain -> $domain"
docker run --rm --network none --user 1000:1000 -v "${project}_core-data:/core" -v "${project}_library-data:/library" \
  --entrypoint node "$core_image" --disable-warning=ExperimentalWarning --import tsx src/move-cli.ts \
  rebase "$old_domain" "$old_content" "$domain" "$content" "${RESTORE_OWNER:-}"
if [ -n "$write_image" ] && [ "$old_domain $old_content" != "$domain $content" ]; then
  docker run --rm --network none -v "${project}_write-data:/data" --entrypoint npx "$write_image" \
    tsx server/rebase.ts "$old_domain" "$old_content" "$domain" "$content"
fi

echo "5/5 Start"
docker compose up -d --no-build
i=0
until [ "$(docker compose ps --format '{{.Service}} {{.Health}}' | grep -cE '^(core|artifact-server) healthy$')" -ge 2 ]; do
  i=$((i + 1)); [ $i -lt "${RESTORE_TRIES:-90}" ] || { echo "Dada Page does not answer with the restored data." >&2; exit 1; }
  sleep 2
done
trap - EXIT INT TERM
box $volumes --entrypoint sh "$core_image" -c '
  for v in core library write; do mv /restore/$v/.before-restore /restore/$v/.old-data; done
  rm -rf /restore/*/.old-data'
echo "Restored: https://$domain"
