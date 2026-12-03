# CLIPSEY (clip-it)

Agentic gaming-clip system: watch YouTube Shorts + X sources, draft vertical clips with captions, **approve before publish**, then optionally **post to X or YouTube** from History. Shared workspace for you + partner.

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
           │ sources, jobs, │◄─────────│ yt-dlp/gallery-dl│─────────►│ clip renders    │
           │ approvals,     │  read/   │ + FFmpeg         │  upload  │ (S3 API)        │
           │ OAuth tokens,  │  write   │ HTTP :8787       │          └─────────────────┘
           │ intel, events  │          └──────────────────┘
           └────────────────┘
```

### Pipeline

1. **Watch** — Browser hits Vercel `POST /api/watch/run` (logged in). Vercel forwards to the Railway worker with `WORKER_SHARED_SECRET`.
2. **Scan** — Worker lists sources (YouTube via yt-dlp, X via gallery-dl), ranks clips, downloads, vertical-crops with FFmpeg, uploads renders to S3, writes `awaiting_approval` jobs to Neon.
3. **Captions** — Worker drafts hook/caption with OpenAI when `OPENAI_API_KEY` is set.
4. **Approve / reject** — Approvals UI only records the decision. **Approve never auto-posts.**
5. **Post** — On **History**, press **/POST TO X** or **/POST TO YOUTUBE** when ready. Web pulls the render from S3 and publishes via OAuth (X media upload or YouTube Shorts insert).

---

## Product flow (MVP)

| Step | Where | What |
| --- | --- | --- |
| Connect accounts | `/accounts` | Add owned YT/X handles; **Connect YouTube** / **Connect X** for publish OAuth |
| Watchlist | `/watchlist` | Up to 20 sources per owned account |
| Run Watch | Live / Watchlist | Scan → download → render → Approvals queue |
| Approve / reject | `/approvals` | Taste training only — no live post |
| Publish | `/history` | Explicit **/POST TO X** or **/POST TO YOUTUBE** |
| Learn | Patterns / Metrics | Approve/reject (+ posted) outcomes |

Platforms in scope now: **YouTube Shorts** + **X**. TikTok/Instagram owned accounts can exist in schema; watch/publish for those is not wired yet.

### X media notes

- X progressive MP4s sometimes ship a **silent AAC stub**. The worker rejects unusable audio (bitrate / volume) and muxes real HLS audio instead.
- X listing needs `X_COOKIES` (Netscape jar with `.x.com`). Downloads use the same residential proxy path as YouTube when configured.
- X **posting** needs Developer Console OAuth 2.0 + API credits — separate from cookies.

### YouTube media notes

- Worker image includes **bgutil PO-token** provider for yt-dlp.
- Cookies (`YOUTUBE_COOKIES`) + optional `MEDIA_PROXY` / `MEDIA_PROXY_POOL` help when datacenter IPs get bot-checked.

---

## Hosted usage (you + partner)

1. Open [https://clipsey.vercel.app](https://clipsey.vercel.app)
2. Log in with `CLIPSEY_USERS` credentials (Vercel env)
3. **Accounts** — create owned YT/X account; connect OAuth if you want posting
4. **Watchlist** — add source handles
5. **Run Watch** — wait on Live / Approvals
6. **Approvals** — approve or reject
7. **History** — **/POST** when you want it live
8. **Patterns / Metrics** — shared learning view

Both of you share the same Neon DB, worker, and bucket.

Ops detail: **[DEPLOY.md](./DEPLOY.md)**.

---

## What is Railway?

Railway hosts the **long-running worker** (and S3-compatible bucket). Vercel alone cannot run multi-minute yt-dlp/FFmpeg jobs reliably.

| Piece | Host |
| --- | --- |
| Dashboard | Vercel (`apps/web`) |
| Watch / FFmpeg worker | Railway (`apps/worker` Docker) |
| Renders | Railway Bucket (S3 API) |
| Database | Neon Postgres |

Worker health: `GET https://worker-production-eef425cf.up.railway.app/health`  
Authenticated worker routes require header `x-clipsey-worker-key: $WORKER_SHARED_SECRET`.

**Note:** Railway does not always auto-deploy from GitHub for this service. After worker/media/agent changes, confirm a new Railway deploy (or `railway up`) so production matches `main`.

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
# WORKER_URL=http://localhost:8787 in apps/web/.env.local
```

Needs `ffmpeg` + `yt-dlp` (+ `gallery-dl` for X lists). Or use the Docker worker image.

### Same workspace as production?

If local `.env` points at the same Neon / `WORKER_URL` / `S3_*` as production, localhost and [clipsey.vercel.app](https://clipsey.vercel.app) share one workspace.

---

## Environment variables

We use real env files only (no committed secrets):

| File | Used by | In git? |
| --- | --- | --- |
| **`.env`** | Root scripts | **No** |
| **`apps/web/.env.local`** | Next.js local | **No** |
| **Vercel / Railway dashboards** | Production | n/a |

### Web (Vercel)

| Key | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon |
| `NEXT_PUBLIC_APP_URL` | Public site URL |
| `CLIPSEY_AUTH_SECRET` | Session signing |
| `CLIPSEY_USERS` | `email:password,...` logins |
| `WORKER_URL` / `WORKER_SHARED_SECRET` | Call Railway worker |
| `S3_*` | Stream/upload renders |
| `X_CLIENT_ID` / `X_CLIENT_SECRET` / `X_REDIRECT_URI` | X OAuth publish |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | YouTube OAuth publish |

### Worker (Railway)

| Key | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon |
| `WORKER_SHARED_SECRET` | Auth for `/watch/*` |
| `S3_*` / `MEDIA_ROOT` | Renders |
| `YOUTUBE_COOKIES` / `X_COOKIES` | Listing/download jars (Netscape) |
| `MEDIA_PROXY` or `MEDIA_PROXY_POOL` | Residential proxy for YT+X |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | Captions + ranking |
| `JOB_CONCURRENCY` / `JOB_TIMEOUT_MS` | Throughput / hang limits |
| `MAX_CLIP_DURATION_SECONDS` / `LIMIT_PER_SOURCE` | Scan caps |

---

## Making this repo public

**Current git tree is OK to set public** — verified:

- `.env`, `.env.*`, cookie jars, `media-data/`, `.vercel/` are gitignored and **not tracked**
- No Neon / S3 / OpenAI / X client secret / proxy passwords found in tracked files or recent history searches
- App login + worker shared secret protect hosted APIs; `/health` is the only public worker route
- OAuth client secrets and DB credentials live in Vercel/Railway/Neon — not in the repo

**Before flipping public (recommended):**

1. Confirm GitHub → Settings → Secrets / Actions has nothing sensitive in plaintext workflow files (none required today).
2. Rotate anything ever pasted in chat or screenshots: `X_CLIENT_SECRET`, OpenAI key, Neon URL, S3 keys, `WORKER_SHARED_SECRET`, `CLIPSEY_USERS` passwords, proxy creds.
3. Keep production cookies (`YOUTUBE_COOKIES` / `X_COOKIES`) only in Railway env — never commit Netscape jars.
4. Don’t open Neon / Railway / Vercel team access to the world; public git ≠ public infra.
5. Remember OAuth access tokens for connected accounts live **in Neon** (`owned_accounts.oauth_tokens`). Protect `DATABASE_URL` as carefully as a password.

Public code + private hosted secrets is the intended model.

---

## Repo layout

```
apps/web             Next.js dashboard + APIs → Vercel
apps/worker          Watch/FFmpeg HTTP worker → Railway
packages/agent       Watch pipeline, LLM, intel, learning
packages/db          Drizzle schema + client
packages/media       yt-dlp / gallery-dl / ffmpeg + S3 + X audio mux
packages/platforms   YouTube + X OAuth and publish helpers
packages/shared      Shared types
```

## Scripts

| Command | What |
| --- | --- |
| `pnpm dev` | Web on :3000 |
| `pnpm db:setup` | Push schema + seed |
| `pnpm db:studio` | Drizzle Studio |
| `pnpm worker` | Start worker HTTP |

---

## Deploy references

- Live web: https://clipsey.vercel.app  
- Worker health: `GET https://worker-production-eef425cf.up.railway.app/health`  
- Step-by-step hosting: **[DEPLOY.md](./DEPLOY.md)**

### Auto-deploys

| Host | Trigger |
| --- | --- |
| **Vercel** (`apps/web`) | Push to `main` |
| **Railway** (`worker`) | Watched paths (`apps/worker`, packages, lockfile) — **confirm deploy** after media/agent changes; CLI `railway up` if GitHub didn’t ship |

**Cost:** worker uses Railway serverless sleep after idle; Neon + bucket data persist. First request after sleep may cold-boot for a few seconds.
