# Build context: the repository root (see compose.yaml).
FROM node:24-bookworm-slim
WORKDIR /app/deck
COPY deck/package.json deck/package-lock.json ./
RUN npm ci && npm cache clean --force
COPY deck/ ./
WORKDIR /app/connector
COPY connector/package.json connector/package-lock.json ./
RUN npm ci && npm cache clean --force
COPY connector/ ./
COPY skills/ /app/skills/
RUN npm run build:ui
ENV SKILLS_DIR=/app/skills DATA_DIR=/data PORT=3001
EXPOSE 3001
CMD ["npx", "tsx", "src/main.ts"]
