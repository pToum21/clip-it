# CLIPSEY hosted setup (you + partner)

Goal: shared Clipsey workspace that isn’t locked to one laptop.

## Architecture

| Piece | Where | Why |
| --- | --- | --- |
| Dashboard (`apps/web`) | **Vercel** | Next.js UI + APIs |
| Postgres | **Neon** (or Supabase) | shared DB for both of you |
| Watch/FFmpeg worker | **Railway** / Fly / VPS | long yt-dlp + ffmpeg jobs |
| Media files | **Railway Bucket** or Cloudflare R2 (S3 API) | renders not stuck on one disk |
| Login | env users | you + partner credentials |

Publish/OAuth can wait until the LLM layer is ready.

## 1) Hosted Postgres (Neon)

1. Create a Neon project
2. Copy the connection string
3. From your machine:

```bash
DATABASE_URL="postgresql://..." pnpm db:setup
```

## 2) Object storage (Railway Bucket preferred)

Easiest path: create an S3-compatible bucket in the same Railway project:

```bash
railway bucket create clipsey-media --region iad
railway bucket credentials --bucket clipsey-media --json
```

Then set on **both** Vercel and the worker:

```env
S3_ENDPOINT=https://t3.storageapi.dev   # from credentials
S3_REGION=auto
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_BUCKET=...                           # railway may append a suffix
```

Cloudflare R2 also works with the same `S3_*` vars.

When these are set, the worker uploads renders and the web app streams them via `/api/media/...`.

## 3) Worker (Railway)

1. New Railway project from this repo
2. Use `apps/worker/Dockerfile` (see `railway.toml`)
3. Set env:

```env
DATABASE_URL=...
CLIPSEY_ROOT=/app
WORKER_MODE=http
PORT=8787
WORKER_SHARED_SECRET=long-random-string
LIMIT_PER_SOURCE=20
MAX_CLIP_DURATION_SECONDS=90
# Speed: overlap 2 clip download/edits; fail a hung job after 4 minutes.
JOB_CONCURRENCY=2
JOB_TIMEOUT_MS=240000
S3_ENDPOINT=...
S3_REGION=auto
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_BUCKET=clipsey-media
MEDIA_ROOT=/tmp/clipsey-media
# YouTube: worker ships bgutil PO-token provider (auto). Cookies still help when
# Railway's datacenter IP is flagged — refresh less often, don't rely on them alone.
# Optional residential proxy is the durable fix for burned IPs:
# YOUTUBE_PROXY=http://user:pass@residential-host:port
YOUTUBE_COOKIES=# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\t...
# Optional: X/Twitter watch scans (gallery-dl list + yt-dlp download).
# Prefer a jar that includes .x.com / .twitter.com rows. If omitted, X listing
# falls back to YOUTUBE_COOKIES when that file also has X cookies.
X_COOKIES=# Netscape HTTP Cookie File\n.x.com\tTRUE\t/\tTRUE\t0\t...
# LLM captions + taste-aware ranking (worker runs the agent)
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4.1-mini
```

Export tips: https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies  
Use a dedicated Google account you do not browse with daily — cookies go stale if that session keeps refreshing.

X watch: add an owned **x** account, watch X handles on its watchlist, then run watch as usual. Worker image needs `gallery-dl` (included in Dockerfile).

4. Public URL example: `https://clipsey-worker.up.railway.app`

Health check: `GET /health`

## 4) Web (Vercel)

1. Import the GitHub repo into Vercel
2. Root/app settings: Next.js app at `apps/web`
3. Env:

```env
DATABASE_URL=...
NEXT_PUBLIC_APP_URL=https://your-app.vercel.app
CLIPSEY_AUTH_SECRET=long-random-string
CLIPSEY_USERS=you@clipsey.local:chooseAPassword,partner@clipsey.local:chooseAPassword
WORKER_URL=https://clipsey-worker.up.railway.app
WORKER_SHARED_SECRET=same-as-worker
S3_ENDPOINT=...
S3_REGION=auto
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_BUCKET=clipsey-media
MAX_CLIP_DURATION_SECONDS=90
LIMIT_PER_SOURCE=20
```

4. Deploy

Login at `/login` with the emails/passwords from `CLIPSEY_USERS`.

## 5) Local still works

Without `CLIPSEY_USERS` / `WORKER_URL`, local Docker Postgres + in-process watch keep working as before.

```bash
docker compose up -d
pnpm db:setup
pnpm dev
```

Optional local worker HTTP:

```bash
pnpm --filter @clipsey/worker start
# then set WORKER_URL=http://localhost:8787 in apps/web/.env.local
```

## Shared vs separate data

This first hosted cut is a **shared workspace** (same DB, same watchlists/history). Both of you operate Clipsey together.

Later we can add true multi-tenant workspaces if you want isolated taste models.
