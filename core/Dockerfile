FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# git: version history. ffmpeg: previews of photos, videos and sounds in the media library.
# libheif-examples: heif-convert, for iPhone photos (HEIC) that ffmpeg cannot read.
# libtiff-tools: tiffcp, rewrites tiled TIFF (macOS) that ffmpeg reads as black.
# Newer Debian splits the HEIC decoder into a plugin; older releases have it built in.
RUN apt-get update && apt-get install -y --no-install-recommends git ffmpeg libheif-examples libtiff-tools \
  && (apt-get install -y --no-install-recommends libheif-plugin-libde265 || true) && rm -rf /var/lib/apt/lists/*
RUN npm ci --omit=dev && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src
RUN mkdir -p /data && chown node:node /data
USER node
# The release version (v1.2.3), set by the release workflow. "dev" when built from source.
ARG DADA_VERSION=dev
ENV DADA_DATA_DIR=/data PORT=4000 DADA_VERSION=${DADA_VERSION}
LABEL org.opencontainers.image.version=${DADA_VERSION}
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --retries=6 CMD node -e "fetch('http://127.0.0.1:4000/id/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "--import", "tsx", "src/main.ts"]
