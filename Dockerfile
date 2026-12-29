# syntax=docker/dockerfile:1

# =============================================================================
# Stage 1: Build static Astro + Svelte 5 frontend
# Supports linux/amd64 and linux/arm64
# =============================================================================
FROM node:24-bookworm-slim AS frontend-builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY astro.config.mjs svelte.config.js tsconfig.json ./
COPY public ./public
COPY profiles ./profiles
COPY src ./src
COPY seed ./seed

RUN npm run build

# =============================================================================
# Stage 2: Python 3.13 FastAPI + SQLite + yt-dlp + ffmpeg runtime
# =============================================================================
FROM python:3.13-slim-bookworm AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/server/.venv/bin:${PATH}" \
    DATA_DIR=/data \
    STATIC_DIR=/app/dist \
    PROFILES_DIR=/app/profiles \
    HOST=0.0.0.0 \
    PORT=8080

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ffmpeg \
        ca-certificates \
        curl \
        libatomic1 \
        libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /app/server

# Install third-party dependencies first for optimal Docker layer caching
COPY server/pyproject.toml server/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project --no-cache

# Install the lingualab-server package
COPY server/src ./src
RUN uv sync --frozen --no-dev --no-cache

# Both stages use Debian Bookworm so yt-dlp can run Node without the npm toolchain.
COPY --from=frontend-builder /usr/local/bin/node /usr/local/bin/node
RUN node --version \
    && /app/server/.venv/bin/python -c "import yt_dlp, yt_dlp_ejs; print('yt-dlp ejs ready')"

# Copy compiled frontend and built-in language profiles
COPY --from=frontend-builder /app/dist /app/dist
COPY profiles /app/profiles

# Docker copies these directories and their ownership into a fresh named volume.
RUN groupadd --system lingualab \
    && useradd --system --gid lingualab --create-home --home-dir /home/lingualab lingualab \
    && install -d -m 0700 -o lingualab -g lingualab /data /data/media \
    && chmod -R a+rX /app

WORKDIR /app
USER lingualab

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/api/health >/dev/null || exit 1

CMD ["/app/server/.venv/bin/lingualab-server"]
