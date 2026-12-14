# CLIPSEY (clip-it)

X-first agentic creator system. **V2 phase 1** watches up to **10 mentor accounts**, learns a blended creator persona from their posts, and shows that training memory in a live dashboard — **learn only, no auto-posting yet**.

**Live app:** [https://clipsey.vercel.app](https://clipsey.vercel.app)

Shared workspace for you + partner (same Neon DB, worker, and bucket).

---

## Current product (V2 phase 1)

| Surface | Route | What |
| --- | --- | --- |
| **Mentors** | `/` (alias `/mentors`) | Observe dashboard: run/scan logs, cadence, **training-lab persona**, per-mentor evidence |
| **Knowledge** | `/knowledge` | 3D particle cloud of saved mentor events + full persona inspect panel |
| **Watchlist** | `/watchlist` | Add/remove X mentors for an owned account (max **10**) |
| **Accounts** | `/accounts` | Owned X account + OAuth connect |

Observe window: about **7 days** from first start (`MENTOR_OBSERVE_DAYS`). Action queue stays **off** during learn-only.

### What “mentors” vs “persona” means

- **Mentors** = training sources on the watchlist (other X accounts you study).
- **Blended persona** = who Clipsey should **act as** — a person/creator voice synthesized from mentor posts. It is **not** a mentor, coach, or advisor.
- Persona updates are **incremental**: keep stable traits, fold in new evidence, log what changed, surface **tweak hints** for human review.

### Observe scan (cost-aware)

1. For each mentor, pull the **last ~40** timeline posts.
2. When already caught up, use X **`since_id`** so incremental scans mostly skip known tweets.
3. New posts are labeled (why-tag + reason), stored as `mentor_events`, then folded into blended + per-mentor briefs.

Manual: **/RUN OBSERVE NOW** on Mentors (streams live logs).  
Automatic: GitHub Actions wakes Railway about every **3 hours** and runs the observe job while the connection keeps the worker awake.

---

## How the deployed system works

```
┌─────────────────┐     cookie auth      ┌──────────────────┐
│  You / partner  │ ───────────────────► │  Vercel          │
│  browser        │                      │  apps/web        │
└─────────────────┘                      │  (Next.js UI+API)│
                                         └────────┬─────────┘
                                                  │
         ┌────────────────────────────────────────┼──────────────────────────┐
         │                                        │                          │
         ▼                                        ▼                          ▼
┌────────────────┐                     ┌──────────────────┐        ┌─────────────────┐
│ Neon Postgres  │◄────────────────────│ Railway worker   │───────►│ Railway Bucket  │
│ mentors, events│  read/write         │ observe tick     │  S3    │ (legacy renders)│
│ briefs, OAuth  │                     │ HTTP :8787       │        └─────────────────┘
│ agent events   │                     │ sleep when idle  │
└────────────────┘                     └────────▲─────────┘
                                                │
                                   GitHub Actions every 3h
                                   /health wake + POST observe
```

| Piece | Host |
| --- | --- |
| Dashboard + most APIs | Vercel (`apps/web`) |
| Mentor observe worker | Railway (`apps/worker`, Docker, `sleepApplication`) |
| Database | Neon Postgres |
| Optional clip renders (V1 leftover) | Railway Bucket (S3 API) |

Worker health: `GET https://worker-production-eef425cf.up.railway.app/health`  
Authenticated worker routes need `x-clipsey-worker-key: $WORKER_SHARED_SECRET`.

### Cadence (~every 3 hours)

| Path | What |
| --- | --- |
| Railway worker (primary) | `sleepApplication = false` — in-process timer every `WATCH_POLL_MS` (default 3h) |
| Vercel Schedule | `0 */3 * * *` → [`/api/cron/mentor-observe`](./apps/web/app/api/cron/mentor-observe/route.ts) wakes worker + `POST /brain/mentor-observe` |
| GitHub Actions (backup) | [`.github/workflows/mentor-observe-cron.yml`](./.github/workflows/mentor-observe-cron.yml) same wake + POST |
| Manual | Mentors UI → `/RUN OBSERVE NOW` |

Vercel needs **`CRON_SECRET`** (Bearer auth; falls back to `WORKER_SHARED_SECRET` if unset). GitHub needs **`WORKER_URL`** + **`WORKER_SHARED_SECRET`**.

GitHub’s scheduled Actions alone proved too sparse while the worker slept — timers cannot fire on a sleeping Railway process.

---

## Hosted usage (you + partner)

1. Open [https://clipsey.vercel.app](https://clipsey.vercel.app)
2. Log in with `CLIPSEY_USERS` (Vercel env)
3. **Accounts** — add owned **X** handle; **Connect X** OAuth
4. **Watchlist** — add up to **10** mentor `@handles`
5. **Mentors** — **/RUN OBSERVE NOW** (or wait for the ~3h auto scan)
6. **Knowledge** — explore the particle cloud; scroll the **training lab** for persona, evidence, learning log, tweak hints
7. Mentors **/UPDATE** — re-fold the blended persona from existing events (no X scan)

Ops detail: **[DEPLOY.md](./DEPLOY.md)**.

---

## Knowledge / training lab

Saved mentor posts become particles (colored by kind: post / quote / reply / repost). Click a particle for text, why-tag, parent context, and metrics.

The **blended persona** panel shows:

- Headline + long description  
- Voice, topics, tone, content mix, quote/reply/own-thread, avoid notes  
- Cadence + kind mix + why-tags  
- Sample hooks + evidence snippets  
- **Tweak hints** and a **learning log** (what each update folded in)

Briefs are stored in Neon (`mentor_briefs`) as JSON and grow over the observe window.

---

## Local development

```bash
pnpm install
docker compose up -d          # Postgres on localhost:5433
pnpm db:setup
pnpm dev                      # http://localhost:3000 (Next + Turbopack)
```

Optional local worker:

```bash
pnpm --filter @clipsey/worker start
# WORKER_URL=http://localhost:8787 in apps/web/.env.local
```

For LLM calls: `OPENAI_API_KEY` plus `OPENAI_MODEL` (observe/labels, default `gpt-6-luna`) and `OPENAI_DRAFT_MODEL` (propose/captions, default `gpt-6.1-terra`) in `apps/web/.env.local` and/or the worker env.

If local `.env` points at the same Neon / `WORKER_URL` as production, localhost and clipsey.vercel.app share one workspace.

---

## Environment variables

Real env files only (no committed secrets):

| File | Used by | In git? |
| --- | --- | --- |
| **`.env`** | Root scripts | **No** |
| **`apps/web/.env.local`** | Next.js local | **No** |
| **Vercel / Railway / GitHub Actions** | Production | n/a |

### Web (Vercel)

| Key | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon |
| `NEXT_PUBLIC_APP_URL` | Public site URL |
| `CLIPSEY_AUTH_SECRET` | Session signing |
| `CLIPSEY_USERS` | `email:password,...` logins |
| `WORKER_URL` / `WORKER_SHARED_SECRET` | Call Railway worker |
| `CRON_SECRET` | Bearer for `/api/cron/*` (Vercel Schedule); can match `WORKER_SHARED_SECRET` |
| `OPENAI_API_KEY` / `OPENAI_MODEL` / `OPENAI_DRAFT_MODEL` | Luna for observe/labels; Terra for propose + captions |
| `X_CLIENT_ID` / `X_CLIENT_SECRET` / `X_REDIRECT_URI` | X OAuth |
| `S3_*` | Legacy render streaming (V1) |

### Worker (Railway)

| Key | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon |
| `WORKER_SHARED_SECRET` | Auth for worker routes |
| `OPENAI_API_KEY` / `OPENAI_MODEL` / `OPENAI_DRAFT_MODEL` | Observe (Luna) + draft/propose (Terra) |
| `S3_*` / `MEDIA_ROOT` | Legacy media (V1) |
| `X_COOKIES` / `YOUTUBE_COOKIES` | Listing/download jars when used |
| `MEDIA_PROXY` / `MEDIA_PROXY_POOL` | Optional residential proxy |

### GitHub Actions

| Secret | Purpose |
| --- | --- |
| `WORKER_URL` | Railway worker base URL for the 3h wake + observe job |
| `WORKER_SHARED_SECRET` | Same as Railway — required for `POST /brain/mentor-observe` |

The cron workflow **wakes** via `/health?wake=1` (queues observe), then **POSTs** `/brain/mentor-observe` and waits so Railway stays awake for the whole scan.

---

## Repo layout

```
apps/web             Next.js dashboard + APIs → Vercel
apps/worker          Observe/media HTTP worker → Railway
packages/agent       Mentor observe, briefs, knowledge, LLM helpers
packages/db          Drizzle schema + client (mentor_events, mentor_briefs, …)
packages/media       yt-dlp / gallery-dl / ffmpeg + S3 (V1 path)
packages/platforms   X timeline + OAuth helpers
packages/shared      Caps (MENTOR_MAX_PER_OWNED=10, MENTOR_OBSERVE_DAYS=7, …)
.github/workflows    mentor-observe-cron.yml (wake Railway)
```

## Scripts

| Command | What |
| --- | --- |
| `pnpm dev` | Web on :3000 |
| `pnpm db:setup` | Push schema + seed |
| `pnpm db:studio` | Drizzle Studio |
| `pnpm worker` | Start worker HTTP |

---

## Deploy

| Host | Trigger |
| --- | --- |
| **Vercel** (`apps/web`) | Push to `main` (GitHub integration) |
| **Railway** (`worker`) | Push touching `railway.toml` watchPatterns (`apps/worker`, `packages/*`, lockfile, …) |

**One deploy path per change:** after a git push, do **not** also run `vercel --prod` / `railway up` for the same commit (avoids double builds). CLI only if GitHub deploy failed or for env-only / emergency hotfix.

- Live web: https://clipsey.vercel.app  
- Worker health: `GET https://worker-production-eef425cf.up.railway.app/health`  
- Step-by-step: **[DEPLOY.md](./DEPLOY.md)**

**Cost:** Railway sleeps when idle; the 3h wake keeps observe alive without a forever-on process. Neon data persists.

---

## V1 note (clip pipeline)

Older YouTube Shorts / X **watch → render → approve → post** code still lives under `packages/agent`, `packages/media`, and some APIs. The **UI nav is V2-only** (Mentors / Knowledge / Watchlist / Accounts). Phase 1 does not auto-queue posts from mentor learning.

---

## Making this repo public

**Current git tree is OK to set public** if you keep secrets out of git:

- `.env`, `.env.*`, cookie jars, `media-data/`, `.vercel/` are gitignored
- Hosted secrets live in Vercel / Railway / Neon / GitHub Actions secrets
- Protect `DATABASE_URL` (OAuth tokens for connected accounts live in Neon)

Rotate anything ever pasted in chat before flipping the repo public.
