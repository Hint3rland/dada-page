#!/usr/bin/env bash
# Build artifact-server with the Dada Page interface.
# Usage: web/build.sh [checkout-dir]   (default: ./artifact-server next to this repo)
# Needs: git, Node 24, pnpm.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="${1:-$HERE/../../artifact-server}"
BASE=3bc81d4   # plannotator/artifact-server main, v0.1.2+75

if [ ! -d "$DIR/.git" ]; then
  git clone https://github.com/plannotator/artifact-server.git "$DIR"
fi
cd "$DIR"
if git rev-parse -q --verify dada-pages >/dev/null; then
  echo "Branch dada-pages already exists in $DIR. Delete it to rebuild from scratch." >&2
  exit 1
fi
git checkout -q -b dada-pages "$BASE"
git am -q "$HERE"/patches/*.patch
pnpm install --frozen-lockfile=false
pnpm --filter ./apps/web build
echo "Done. The interface is in $DIR/dist/web. Deploy as usual from $DIR."
