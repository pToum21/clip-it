FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip ffmpeg ca-certificates \
  && ln -sf /usr/bin/python3 /usr/local/bin/python \
  && pip3 install --break-system-packages yt-dlp \
  && rm -rf /var/lib/apt/lists/*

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

ENV NODE_ENV=production
ENV WORKER_MODE=http
ENV PORT=8787
EXPOSE 8787

CMD ["pnpm", "--filter", "@clipsey/worker", "start"]
