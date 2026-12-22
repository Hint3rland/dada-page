#!/bin/sh
# Back up Dada Page: accounts (core) and the library (pages, versions, comments).
# Safe while running: SQLite files are copied with SQLite's own backup, the rest is read by tar straight
# from the volumes. Nothing big is copied to a temp folder: the disk only needs room for the new archive.
#
#   ./backup.sh                 writes backups/dada-YYYYmmdd-HHMM.tar.gz, keeps the last 14
#   BACKUP_RCLONE_REMOTE=r2:my-bucket/dada ./backup.sh   also copies it off the server with rclone
#   BACKUP_DIR=/some/folder     where to write (default ./backups); BACKUP_ENV_FILE: which settings file to keep (default .env)
#
# Nightly, with cron (crontab -e):
#   30 3 * * * cd /path/to/deploy/selfhost && ./backup.sh >> backups/backup.log 2>&1
set -eu
cd "$(dirname "$0")"
project=${COMPOSE_PROJECT_NAME:-dada-pages}
keep=${BACKUP_KEEP:-14}
stamp=$(date +%Y%m%d-%H%M)
dir=${BACKUP_DIR:-backups}
case $dir in /*) ;; *) dir="$PWD/$dir" ;; esac
mkdir -p "$dir"
# The core image has Node with SQLite: the one this install runs, else whatever core image is here.
core_image=$(docker compose images -q core 2>/dev/null | head -1)
[ -n "$core_image" ] || core_image=$(docker compose config --images 2>/dev/null | grep -- '-core:' | head -1)
[ -n "$core_image" ] || { echo "No core image found: start Dada Page first (docker compose up -d)." >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Every volume is mounted read-only at /vol/<name>, in the same place each time.
vols="-v ${project}_core-data:/vol/core:ro -v ${project}_library-data:/vol/library:ro"
names="core library"
# Dada Write's documents, when this install runs it.
if docker volume inspect "${project}_write-data" >/dev/null 2>&1; then
  vols="$vols -v ${project}_write-data:/vol/write:ro"; names="$names write"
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
        const rel = path.relative(src, file);
        if (/-(wal|shm|journal)$/.test(file)) continue;
        // A move under way (its own archive and secrets), and what restore.sh sets aside.
        if (/^(moves|\.before-restore[^/]*|\.old-data)\//.test(rel)) continue;
        const dest = path.join("/out", name, rel);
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
echo "Backup: $out ($(du -h "$out" | cut -f1))"

ls -1t "$dir"/dada-*.tar.gz | tail -n +$((keep + 1)) | xargs -r rm -f

if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  docker run --rm -v "$dir:/backups:ro" -v "${RCLONE_CONFIG_DIR:-$HOME/.config/rclone}:/config/rclone:ro" \
    rclone/rclone copy "/backups/dada-$stamp.tar.gz" "$BACKUP_RCLONE_REMOTE"
  echo "Copied to $BACKUP_RCLONE_REMOTE"
fi
