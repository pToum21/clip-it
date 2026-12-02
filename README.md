# CLIPSEY (clip-it)

Internal agentic clipping dashboard + worker.

## Stack

- `apps/web` — Next.js dashboard → **Vercel**
- `apps/worker` — watch/download/FFmpeg control plane → **Railway** (or Fly/VPS)
- `packages/*` — shared agent/db/media/platforms
- `docker-compose.yml` — local Postgres (pgvector on **5433**) + Redis

## Quick start (local)

```bash
pnpm install
docker compose up -d
pnpm db:setup
pnpm dev
```

Dashboard: [http://localhost:3000](http://localhost:3000)

Optional local worker HTTP:

```bash
pnpm --filter @clipsey/worker start
```

Requires `ffmpeg` + `yt-dlp`.

## Hosted (you + partner)

See **[DEPLOY.md](./DEPLOY.md)** for Neon + R2 + Railway + Vercel + login setup.

Auth (hosted):

```env
CLIPSEY_AUTH_SECRET=...
CLIPSEY_USERS=you@clipsey.local:pass1,partner@clipsey.local:pass2
WORKER_URL=https://your-worker.example
WORKER_SHARED_SECRET=...
```

## Product model (MVP)

- Shared workspace for operators (you + partner)
- 1 owned account × TikTok / Instagram / YouTube / X
- Up to 20 source accounts per owned account
- Dual-track learning: proven sources (A) + our post outcomes (B)
- Approve-before-publish (publish later, after LLM)

DB helpers: `pnpm db:push` · `pnpm db:seed` · `pnpm db:studio`
