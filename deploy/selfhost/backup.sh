#!/bin/sh
# Back up Dada Page: accounts (core) and the library (pages, versions, comments).
# Safe while running: SQLite files are copied with SQLite's own backup, the rest is read by tar straight
# from the volumes. Nothing big is copied to a temp folder: the disk only needs room for the new archive.
#
#   ./backup.sh                 writes backups/dada-YYYYmmdd-HHMM.tar.gz, keeps the last 14
#   BACKUP_RCLONE_REMOTE=r2:my-bucket/dada ./backup.sh   also copies it off the server with rclone
#   ./backup.sh --tidy          only removes the archives whose checked copy is on Google Drive (see below)
#   BACKUP_DIR=/some/folder     where to write (default ./backups); BACKUP_ENV_FILE: which settings file to keep (default .env)
#   BACKUP_REPORT=off           do not show the result in Réglages > Outils reliés (used by move.sh)
#
# Nightly: tick "Sauvegarde complète" in Réglages > Outils reliés, with ./update.sh --install-cron done once.
# Without Google Drive, with cron (crontab -e):
#   30 3 * * * cd /path/to/deploy/selfhost && ./backup.sh >> backups/backup.log 2>&1
#
# When an admin chose to free the server, core lists the archives whose copy on the Drive is checked. They are
# removed here before a new one is written: the disk needs room for one archive, not two.
set -eu
cd "$(dirname "$0")"
here=$(pwd)
env_get() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | tr -d "\"'"; }

# Which install is this? The one started from this folder. With two on one server, the default name could be
# the other one's, and its data would be saved instead.
project=${COMPOSE_PROJECT_NAME:-$(env_get COMPOSE_PROJECT_NAME)}
[ -n "$project" ] || project=$(docker ps --filter label=com.docker.compose.service=core \
  --format '{{.Label "com.docker.compose.project"}} {{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null \
  | awk -v a="$here" -v b="$(pwd -P)" '{ p = $1; sub(/^[^ ]+ /, ""); if ($0 == a || $0 == b) { print p; exit } }')
project=${project:-dada-pages}
export COMPOSE_PROJECT_NAME="$project"

keep=${BACKUP_KEEP:-$(env_get BACKUP_KEEP)}; keep=${keep:-14}
stamp=$(date +%Y%m%d-%H%M)
dir=${BACKUP_DIR:-$(env_get BACKUP_DIR)}; dir=${dir:-backups}
case $dir in /*) ;; *) dir="$here/$dir" ;; esac
mkdir -p "$dir"

# Small files shared with core, in its data volume (see core/src/install-backup.ts).
core_cat() { docker compose exec -T core cat "/data/update/$1" </dev/null 2>/dev/null || true; }
report() { # state message
  [ "${BACKUP_REPORT:-on}" != off ] || return 0
  printf '{"state":"%s","at":"%s","message":"%s"}\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(printf %s "$2" | tr -d '"\\' | tr '\n' ' ')" \
    | docker compose exec -T core sh -c 'mkdir -p /data/update && cat > /data/update/backup-status.json.tmp && mv /data/update/backup-status.json.tmp /data/update/backup-status.json' >/dev/null 2>&1 || true
}

# Removes only archives in the backup folder, of the size that was sent.
tidy() {
  core_cat backup-sent | while read -r name size; do
    printf %s "$name" | grep -Eq '^dada-[0-9]{8}-[0-9]{4}\.tar\.gz$' || continue
    f="$dir/$name"
    if [ -f "$f" ] && [ ! -L "$f" ] && [ "$(wc -c < "$f" | tr -d ' ')" = "$size" ]; then
      rm -f "$f" && echo "Removed $f: its checked copy is on Google Drive."
    fi
  done
}

# One at a time: a second one would fill the disk.
lock="$here/.backup.lock"
if ! mkdir "$lock" 2>/dev/null; then
  other=$(cat "$lock/pid" 2>/dev/null || true)
  if [ -z "$other" ] || kill -0 "$other" 2>/dev/null; then
    [ "${1:-}" = "--tidy" ] && exit 0
    echo "Another backup is running ($lock)." >&2; exit 1
  fi
  rm -rf "$lock"; mkdir "$lock"
fi
echo $$ > "$lock/pid"
trap 'rm -rf "$lock"' EXIT
tidy
[ "${1:-}" = "--tidy" ] && exit 0

finished=""
why="La sauvegarde du serveur a échoué. Détails dans backups/backup.log ou backups/update.log."
work=""
end() {
  [ -z "$work" ] || rm -rf "$work"
  rm -rf "$lock"
  [ -n "$finished" ] || report failed "$why"
}
trap end EXIT
# The core image has Node with SQLite: the one this install runs, else whatever core image is here.
core_image=$(docker compose images -q core 2>/dev/null | head -1)
[ -n "$core_image" ] || core_image=$(docker compose config --images 2>/dev/null | grep -E -- '[-/]core:' | head -1)
[ -n "$core_image" ] || { echo "No core image found: start Dada Page first (docker compose up -d)." >&2; exit 1; }
work=$(mktemp -d)

# Every volume is mounted read-only at /vol/<name>, in the same place each time.
vols="-v ${project}_core-data:/vol/core:ro -v ${project}_library-data:/vol/library:ro"
names="core library"
# Dada Write's documents, when this install runs it.
if docker volume inspect "${project}_write-data" >/dev/null 2>&1; then
  vols="$vols -v ${project}_write-data:/vol/write:ro"; names="$names write"
fi

# Is there room? The new archive will be about as big as the last one (or, the first time, as the data).
# Better no archive tonight than a full disk, which would stop Dada Page itself.
expected=$(cat "$dir/.last-size" 2>/dev/null || true)
case $expected in ''|*[!0-9]*)
  # shellcheck disable=SC2086
  expected=$(docker run --rm --user 0 --entrypoint du $vols "$core_image" -sk /vol | awk '{print $1}') ;;
esac
needed=$((expected + expected / 10 + 204800))
free=$(df -Pk "$dir" | awk 'NR==2{print $4}')
if [ "$free" -lt "$needed" ]; then
  why="Pas assez de place sur le serveur : il faut environ $((needed / 1048576 + 1)) Go, il reste $((free / 1048576)) Go. Aucune sauvegarde n'a été faite."
  echo "Backup FAILED ($(date)): not enough room in $dir. Needed: about $((needed / 1024)) MB, free: $((free / 1024)) MB." >&2
  exit 1
fi

# Step 1, in the work folder: a consistent copy of each SQLite database (SQLite's own backup),
# and for every other file only a link to /vol/<name>/<file>. Media are not copied: the work folder stays small.
# shellcheck disable=SC2086
docker run --rm --user 0 --entrypoint node $vols -v "$work:/out" "$core_image" -e '
  const fs = require("node:fs"), path = require("node:path"), { DatabaseSync, backup } = require("node:sqlite");
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name); return e.isDirectory() ? walk(p) : e.isFile() ? [p] : []; });
  (async () => {
    for (const name of process.argv.slice(1)) {
      const src = path.join("/vol", name);
      fs.mkdirSync(path.join("/out", name), { recursive: true });
      for (const file of walk(src)) {
        if (/-(wal|shm|journal)$/.test(file)) continue;
        // A move under way (its own archive and secrets), and what restore.sh sets aside.
        if (/^(moves|\.before-restore[^/]*|\.old-data)\//.test(path.relative(src, file))) continue;
        const dest = path.join("/out", name, path.relative(src, file));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const head = Buffer.alloc(16); const fd = fs.openSync(file, "r"); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
        if (head.toString("latin1").startsWith("SQLite format 3")) await backup(new DatabaseSync(file, { readOnly: true }), dest);
        else fs.symlinkSync(file, dest);
      }
    }
  })().catch((e) => { console.error(e); process.exit(1); });' $names
# The copies were written as root inside the container: give them back so the temp folder can be removed.
docker run --rm --user 0 --entrypoint chown -v "$work:/out" "$core_image" -R -h "$(id -u):$(id -g)" /out
chmod -R go-rwx "$work"
cp "${BACKUP_ENV_FILE:-.env}" "$work/env" 2>/dev/null && chmod 600 "$work/env" || true

# Step 2: tar follows the links (-h) and reads the media straight from the volumes.
# It writes the archive itself into the backup folder, never through the container's output:
# Docker would also keep that output in its own log, a second copy on the same disk.
# The archive is a .part file until it is checked: a failed night never leaves a broken archive that looks good.
out="$dir/dada-$stamp.tar.gz"
fail() {
  rm -f "$out.part"
  echo "Backup FAILED ($(date)): $1. No archive written. Free space: $(df -h "$dir" | awk 'NR==2{print $4}')." >&2
  exit 1
}
# tar exits with 1 when a file changed or went away during the night: that is fine, the rest is saved.
# 2 or more (a full disk, a read error) is a failure.
status=0
# shellcheck disable=SC2086
docker run --rm --log-driver none --user 0 --entrypoint tar $vols -v "$work:/out:ro" -v "$dir:/dest" "$core_image" \
  -C /out --ignore-failed-read --hard-dereference -chzf "/dest/dada-$stamp.tar.gz.part" . || status=$?
[ "$status" -le 1 ] || fail "tar stopped with status $status"
[ -s "$out.part" ] || fail "the archive is empty"
# Read the whole archive back before trusting it.
docker run --rm --log-driver none --user 0 --entrypoint gzip -v "$dir:/dest:ro" "$core_image" \
  -t "/dest/dada-$stamp.tar.gz.part" || fail "the archive is damaged"
docker run --rm --log-driver none --user 0 --entrypoint chown -v "$dir:/dest" "$core_image" \
  "$(id -u):$(id -g)" "/dest/dada-$stamp.tar.gz.part"
mv "$out.part" "$out"
chmod 600 "$out"
du -k "$out" | cut -f1 > "$dir/.last-size"
echo "Backup: $out ($(du -h "$out" | cut -f1))"
finished=1
report done ""

ls -1t "$dir"/dada-*.tar.gz | tail -n +$((keep + 1)) | xargs -r rm -f

if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  docker run --rm -v "$dir:/backups:ro" -v "${RCLONE_CONFIG_DIR:-$HOME/.config/rclone}:/config/rclone:ro" \
    rclone/rclone copy "/backups/dada-$stamp.tar.gz" "$BACKUP_RCLONE_REMOTE"
  echo "Copied to $BACKUP_RCLONE_REMOTE"
fi
