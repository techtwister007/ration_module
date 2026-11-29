# ---------- 1) build the PWA
FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---------- 2) API + worker + renderer
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
# ffmpeg (libass) + fonts for captions: Inter, Noto for Indian scripts, emoji
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fontconfig fonts-inter fonts-noto-core fonts-noto-color-emoji ca-certificates curl unzip \
    && rm -rf /var/lib/apt/lists/*
# Deno: JavaScript runtime yt-dlp needs for YouTube
RUN curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh -s -- -y \
    && deno --version
WORKDIR /app/backend
COPY backend/requirements.txt .
RUN pip install -r requirements.txt
COPY backend/ .
COPY --from=web /web/dist /app/frontend/dist
ENV DATA_DIR=/data DATABASE_URL=sqlite:////data/app.db ENV=prod
VOLUME /data
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fs http://localhost:8000/api/health || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
