#!/bin/sh
# Back up Dada Page: accounts (core) and the library (pages, versions, comments).
# Safe while running: SQLite files are copied with SQLite's own backup, the rest with tar.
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

# The core image has Node with SQLite built in: use it to take consistent copies of every database.
snapshot() {
  volume=$1; name=$2
  docker run --rm --user 0 --entrypoint node \
    -v "${project}_${volume}:/src:ro" -v "$work:/out" "$core_image" -e '
      const fs = require("node:fs"), path = require("node:path"), { DatabaseSync, backup } = require("node:sqlite");
      const out = path.join("/out", process.argv[1]);
      const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name); return e.isDirectory() ? walk(p) : [p]; });
      (async () => {
        for (const file of walk("/src")) {
          const rel = path.relative("/src", file), dest = path.join(out, rel);
          if (/-(wal|shm|journal)$/.test(file)) continue;
          // A move under way (its own archive and secrets), and what restore.sh sets aside.
          if (/^(moves|\.before-restore[^/]*|\.old-data)\//.test(rel)) continue;
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const head = Buffer.alloc(16); const fd = fs.openSync(file, "r"); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
          if (head.toString("latin1").startsWith("SQLite format 3")) await backup(new DatabaseSync(file, { readOnly: true }), dest);
          else fs.copyFileSync(file, dest);
        }
      })().catch((e) => { console.error(e); process.exit(1); });' "$name"
}

snapshot core-data core
snapshot library-data library
# Dada Write's documents, when this install runs it.
if docker volume inspect "${project}_write-data" >/dev/null 2>&1; then snapshot write-data write; fi
# The copies were written as root inside the container: give them back so the temp folder can be removed.
docker run --rm --user 0 --entrypoint chown -v "$work:/out" "$core_image" -R "$(id -u):$(id -g)" /out
chmod -R go-rwx "$work"
cp "${BACKUP_ENV_FILE:-.env}" "$work/env" 2>/dev/null && chmod 600 "$work/env" || true
tar -C "$work" -czf "$dir/dada-$stamp.tar.gz" .
chmod 600 "$dir/dada-$stamp.tar.gz"
echo "Backup: $dir/dada-$stamp.tar.gz ($(du -h "$dir/dada-$stamp.tar.gz" | cut -f1))"

ls -1t "$dir"/dada-*.tar.gz | tail -n +$((keep + 1)) | xargs -r rm -f

if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  docker run --rm -v "$dir:/backups:ro" -v "${RCLONE_CONFIG_DIR:-$HOME/.config/rclone}:/config/rclone:ro" \
    rclone/rclone copy "/backups/dada-$stamp.tar.gz" "$BACKUP_RCLONE_REMOTE"
  echo "Copied to $BACKUP_RCLONE_REMOTE"
fi
