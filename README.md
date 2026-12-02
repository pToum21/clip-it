# CLIPSEY (clip-it)

Agentic gaming-clip system: watch source accounts, propose short clips, **approve before publish**, learn from decisions. Shared workspace for you + partner.

**Live app:** [https://clipsey.vercel.app](https://clipsey.vercel.app)

---

## How the deployed system works

```
┌─────────────────┐     cookie auth      ┌──────────────────┐
│  You / partner  │ ───────────────────► │  Vercel          │
│  browser        │                      │  apps/web        │
└─────────────────┘                      │  (Next.js UI+API)│
                                         └────────┬─────────┘
                                                  │
                    ┌─────────────────────────────┼─────────────────────────────┐
                    │                             │                             │
                    ▼                             ▼                             ▼
           ┌────────────────┐          ┌──────────────────┐          ┌─────────────────┐
           │ Neon Postgres  │          │ Railway worker   │          │ Railway Bucket  │
           │ sources, jobs, │◄─────────│ yt-dlp + FFmpeg  │─────────►│ clip renders    │
           │ approvals,     │  read/   │ HTTP :8787       │  upload  │ (S3 API)        │
           │ intel, events  │  write   └──────────────────┘          └─────────────────┘
           └────────────────┘
```

### Flow when someone clicks **Run Watch**

1. Browser hits Vercel `POST /api/watch/run` (must be logged in).
2. Vercel does **not** download videos. It forwards to the Railway worker with `WORKER_SHARED_SECRET`.
3. Worker scans up to 20 sources (yt-dlp), filters by duration/rules, writes candidate **jobs** to Neon, uploads renders to the S3 bucket.
4. UI polls status / Live events from Neon; Approvals loads `awaiting_approval` jobs.
5. Approve / reject updates the same Neon rows (and training intel). Media playback streams from the bucket via `/api/media/...`.

Publish/OAuth is deferred until the LLM layer is ready.

---

## What is Railway?

Railway is a host for **long-running backends** (and storage), similar in spirit to a small VPS but with git/CLI deploys, env vars, logs, and public URLs built in.

Why Clipsey uses it:

| Need | Why not Vercel alone |
| --- | --- |
| yt-dlp + FFmpeg | Heavy native tools; jobs can run for minutes |
| Always-on HTTP worker | Vercel serverless times out; worker stays up |
| Object storage | Railway **Buckets** are S3-compatible (we store clip files here) |

In this project:

- **Service `worker`** → Docker image from `apps/worker/Dockerfile` (Node + python3 + ffmpeg + yt-dlp)
- **Bucket `clipsey-media`** → S3 API for renders
- Public URL example: `https://worker-production-….up.railway.app` (`GET /health`)

Vercel = dashboard. Railway = muscles + disk for media. Neon = shared brain (database).

---

## Hosted usage (you + partner)

1. Open [https://clipsey.vercel.app](https://clipsey.vercel.app)
2. Log in with the credentials from `CLIPSEY_USERS` (set in Vercel env)
3. Add owned account + source Shorts/handles on **Watchlist**
4. **Run Watch** → wait on Live / status
5. **Approvals** → approve or reject
6. **History / Patterns / Metrics** → shared learning view

Both of you hit the **same** Neon DB and the **same** worker. Whoever runs a scan, both see the jobs and decisions.

More ops detail: **[DEPLOY.md](./DEPLOY.md)**.

---

## Local development

```bash
pnpm install
docker compose up -d          # Postgres on localhost:5433
pnpm db:setup
pnpm dev                      # http://localhost:3000
```

Optional local worker:

```bash
pnpm --filter @clipsey/worker start
# then WORKER_URL=http://localhost:8787 in apps/web/.env.local
```

Needs `ffmpeg` + `yt-dlp` on the machine (or use the Docker worker image).

### Do local scans show up on the deployed app?

**Yes — local is wired to the same Neon DB + Railway worker/bucket as production.**

Approve/reject/watch on `localhost:3000` and on [clipsey.vercel.app](https://clipsey.vercel.app) share one workspace. Local Next still runs on your machine; heavy watch work goes to the hosted Railway worker when `WORKER_URL` is set.

---

## Env files (just `.env`)

We only use real env files — no `.env.example` template:

| File | Used by | In git? |
| --- | --- | --- |
| **`.env`** | Root scripts (`pnpm db:*`) + docs of “what’s configured locally” | **No** |
| **`apps/web/.env.local`** | Next.js (`pnpm dev`) | **No** |
| **Vercel / Railway dashboards** | Hosted production secrets | n/a |

Same keys in both local files (Neon `DATABASE_URL`, Railway `WORKER_URL` / `S3_*`, auth). Keep them gitignored; set hosted values in the Vercel/Railway UIs.

**AI / LLM (worker):** set `OPENAI_API_KEY` (and optional `OPENAI_MODEL`, default `gpt-4.1-mini`) on the Railway worker so Clipsey can draft captions/hooks and use taste-aware ranking. Without it, watch still runs with heuristic ranking + source titles.

---

## Security checklist (current deploy)

What we verified:

- **`.env` / `.env.local` are gitignored** — secrets stay on your machine / host dashboards.
- **No real secrets in the repo** (no Neon/Railway keys committed).
- **Only public client var:** `NEXT_PUBLIC_APP_URL` (non-secret). All DB / S3 / auth / worker secrets are **server-only**.
- **Hosted UI** requires login when `CLIPSEY_AUTH_SECRET` + `CLIPSEY_USERS` are set (middleware).
- **Worker** routes (except `/health`) require header `x-clipsey-worker-key` = `WORKER_SHARED_SECRET`.
- **Vercel production/preview** secrets are stored as encrypted env (not shipped to the browser bundle).

Still good practice:

- Rotate `CLIPSEY_USERS` passwords if they were shared in chat.
- Don’t paste Railway bucket keys or Neon URLs into GitHub issues/PRs.
- Keep partner access via Clipsey login, not by sharing Vercel/Railway account passwords.

---

## Repo layout

```
apps/web          Next.js dashboard → Vercel
apps/worker       Watch/FFmpeg HTTP worker → Railway
packages/agent    Watch pipeline, intel, control
packages/db       Drizzle + schema + seed
packages/media    ffmpeg/yt-dlp + S3 helpers
packages/platforms  YouTube OAuth (later)
packages/shared   Shared types
```

## Scripts

| Command | What |
| --- | --- |
| `pnpm dev` | Web on :3000 |
| `pnpm db:setup` | Push schema + seed |
| `pnpm db:studio` | Drizzle Studio |
| `pnpm worker` | Start worker HTTP |

## Product model (MVP)

- Shared workspace (you + partner)
- 1 owned account × TikTok / Instagram / YouTube / X
- Up to 20 sources per owned account
- Dual-track learning: source taste (A) + later our post outcomes (B)
- Approve-before-publish (publish after LLM)

---

## Deploy references

- Live web: https://clipsey.vercel.app  
- Worker health: `GET https://worker-production-eef425cf.up.railway.app/health`  
- Step-by-step hosting: **[DEPLOY.md](./DEPLOY.md)**

### Auto-deploys

| Host | Trigger |
| --- | --- |
| **Vercel** (`apps/web`) | Every push to `main` |
| **Railway** (`worker`) | Push to `main` **only if** watched paths change (`apps/worker`, agent/media/db/shared/platforms packages, lockfile). UI-only commits skip the worker. |

**Cost:** worker uses Railway **Serverless** (`sleepApplication`) — sleeps after ~5–10 minutes idle, wakes on the next Run Watch / status call. **Neon rows + bucket clips are kept** while it sleeps; only compute pauses. First request after sleep may be a few seconds slower (cold boot).
