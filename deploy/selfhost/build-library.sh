#!/bin/sh
# Build the library (artifact-server) with the Dada Page interface, as a Docker image for THIS machine
# (amd64 or arm64). Then set in .env:  ARTIFACT_SERVER_IMAGE=dada-pages/artifact-server:dada
#
#   ./build-library.sh [path/to/web/patches]
# Needs git and Docker. The patches live in web/patches at the root of this repository.
set -eu
cd "$(dirname "$0")"
PATCHES=$(cd "${1:-../../web/patches}" && pwd)
BASE=3bc81d4   # plannotator/artifact-server main, the version the patches were made on
DIR=${ARTIFACT_SERVER_SRC:-./.artifact-server-src}
ls "$PATCHES"/*.patch >/dev/null 2>&1 || { echo "No patches in $PATCHES" >&2; exit 1; }
[ -d "$DIR/.git" ] || git clone https://github.com/plannotator/artifact-server.git "$DIR"
cd "$DIR"
git fetch -q origin
git checkout -q -B dada-pages "$BASE"
git -c user.name=build -c user.email=build@localhost am -q "$PATCHES"/*.patch
if [ -f Dockerfile ]; then
  docker build -t dada-pages/artifact-server:dada .
elif [ -f packaging/oci/Dockerfile ]; then
  # At 3bc81d4 the Dockerfile lives in packaging/oci and does not copy patches/ (pnpm patchedDependencies)
  # before "pnpm install". Build from a copy that does.
  if [ -d patches ] && ! grep -q "COPY patches" packaging/oci/Dockerfile; then
    sed 's#^COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./#&\nCOPY patches ./patches#' packaging/oci/Dockerfile > .dada.Dockerfile
  else
    cp packaging/oci/Dockerfile .dada.Dockerfile
  fi
  docker build -f .dada.Dockerfile -t dada-pages/artifact-server:dada .
else
  echo "No Dockerfile found at $BASE (looked in . and packaging/oci)." >&2
  exit 1
fi
echo "Built dada-pages/artifact-server:dada. Put ARTIFACT_SERVER_IMAGE=dada-pages/artifact-server:dada in .env"
