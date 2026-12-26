# Build context: the repository root (see compose.yaml).
FROM node:24-bookworm-slim
WORKDIR /app/write
COPY write/package.json write/package-lock.json ./
RUN npm ci && npm cache clean --force
COPY write/ ./
# The small translation function the editor shares with core.
COPY core/src/lang/tag.js core/src/lang/tag.d.ts /app/core/src/lang/
RUN npm run build
ENV DATA_DIR=/data PORT=3002
EXPOSE 3002
CMD ["npx", "tsx", "server/main.ts"]
