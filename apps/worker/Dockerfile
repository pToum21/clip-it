FROM node:22-bookworm-slim

# yt-dlp needs a JS runtime (Deno preferred) for YouTube EJS challenges,
# plus a bgutil PO-token HTTP server so downloads don't depend only on cookies.
# Cookies / residential proxy still help when YouTube flags the datacenter IP.
ARG BGUTIL_VERSION=2.0.2

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip ffmpeg ca-certificates curl unzip git \
    build-essential python3-dev \
    libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev \
  && ln -sf /usr/bin/python3 /usr/local/bin/python \
  && pip3 install --break-system-packages \
       'yt-dlp[default]' \
       gallery-dl \
       "bgutil-ytdlp-pot-provider==${BGUTIL_VERSION}" \
  && curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh \
  && git clone --depth 1 --branch "${BGUTIL_VERSION}" \
       https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git \
       /opt/bgutil-ytdlp-pot-provider \
  && cd /opt/bgutil-ytdlp-pot-provider/server \
  && npm ci \
  && npx tsc \
  && deno --version \
  && yt-dlp --version \
  && gallery-dl --version \
  && pip3 show bgutil-ytdlp-pot-provider \
  && yt-dlp -v --skip-download "https://www.youtube.com/watch?v=jNQXAC9IVRw" 2>&1 \
       | tee /tmp/ytdlp-pot-check.log \
       | grep -qi "PO Token Providers:.*bgutil" \
  && echo "bgutil pot plugin detected by yt-dlp" \
  && rm -rf /var/lib/apt/lists/* /tmp/ytdlp-pot-check.log

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/worker/package.json apps/worker/
COPY packages/agent/package.json packages/agent/
COPY packages/db/package.json packages/db/
COPY packages/media/package.json packages/media/
COPY packages/shared/package.json packages/shared/
COPY packages/platforms/package.json packages/platforms/

RUN pnpm install --frozen-lockfile

COPY . .

# Reconcile deps after full source copy (catches newly added workspace packages like openai).
RUN pnpm install --frozen-lockfile \
  && chmod +x apps/worker/entrypoint.sh

# Chromium for cold reply/quote (X API self-serve blocks these; browser session path).
RUN pnpm --filter @clipsey/platforms exec playwright install --with-deps chromium

ENV NODE_ENV=production
ENV WORKER_MODE=http
ENV PORT=8787
ENV POT_PROVIDER_PORT=4416
ENV POT_PROVIDER_HOME=/opt/bgutil-ytdlp-pot-provider/server
ENV X_BROWSER_HEADLESS=1
EXPOSE 8787

CMD ["apps/worker/entrypoint.sh"]
