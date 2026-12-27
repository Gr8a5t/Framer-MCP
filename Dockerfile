# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV HYPERFRAMES_FFMPEG_PATH=/app/lemo-opuscar/.bin/ffmpeg
ENV HYPERFRAMES_FFPROBE_PATH=/app/lemo-opuscar/.bin/ffprobe
ENV HYPERFRAMES_NO_TELEMETRY=1
ENV HYPERFRAMES_CHROME_SANDBOX=0

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-venv python3-pip curl xz-utils ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

ARG LEMO_OPUSCAR_COMMIT=3a7132b996be0241c1ea0ab180d519f06e6f10b6
RUN curl -fsSL "https://codeload.github.com/lemomo-ai/lemo-opuscar/tar.gz/${LEMO_OPUSCAR_COMMIT}" -o /tmp/lemo-opuscar.tar.gz \
    && tar -xzf /tmp/lemo-opuscar.tar.gz -C /app \
    && mv "/app/lemo-opuscar-${LEMO_OPUSCAR_COMMIT}" /app/lemo-opuscar \
    && rm /tmp/lemo-opuscar.tar.gz
RUN cd /app/lemo-opuscar \
    && npm ci --omit=dev \
    && node node_modules/playwright-core/cli.js install --with-deps chromium-headless-shell \
    && python3 -m venv .venv \
    && .venv/bin/pip install --no-cache-dir -r requirements.txt -r requirements-voice.txt -r requirements-music.txt \
    && mkdir -p .bin \
    && curl -fsSL -o /tmp/ffmpeg.tar.xz https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz \
    && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp \
    && cp /tmp/ffmpeg-*-amd64-static/ffmpeg /tmp/ffmpeg-*-amd64-static/ffprobe .bin/ \
    && chmod +x .bin/ffmpeg .bin/ffprobe \
    && rm -rf /tmp/ffmpeg*

COPY --from=builder /app/dist ./dist
COPY src/server ./src/server
COPY src/types ./src/types
COPY scripts ./scripts
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 4173
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--experimental-strip-types", "--no-warnings", "src/server/httpServer.ts"]
