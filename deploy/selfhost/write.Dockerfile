# Build context: the repository root (see compose.yaml).
FROM node:24-bookworm-slim
WORKDIR /app/write
COPY write/package.json write/package-lock.json ./
RUN npm ci && npm cache clean --force
COPY write/ ./
RUN npm run build
ENV DATA_DIR=/data PORT=3002
EXPOSE 3002
CMD ["npx", "tsx", "server/main.ts"]
