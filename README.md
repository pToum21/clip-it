# CLIPSEY (clip-it)

X-first agentic creator system. **V2** watches up to **10 mentor accounts**, builds a blended creator persona + RAG knowledge base, then proposes posts/replies/reposts/quotes into a **manual approval queue**. Nothing goes live until a human **/APPROVE** and **/POST LIVE**. Autopilot unlock is later.

**Live app:** [https://clipsey.vercel.app](https://clipsey.vercel.app)

Shared workspace for you + partner (same Neon DB, worker, and bucket).

---

## Current product

| Surface | Route | What |
| --- | --- | --- |
| **Mentors** | `/` (alias `/mentors`) | Observe dashboard: run/scan logs, cadence, training-lab persona, per-mentor evidence |
| **Knowledge** | `/knowledge` | 3D particle cloud of mentor events + persona inspect / edit |
| **Queue** | `/approvals` | Propose feed drafts + original posts; pending review. Subpages `/approvals/approved`, `/approvals/rejected`, `/approvals/needs-work` |
| **Watchlist** | `/watchlist` | Add/remove X mentors for an owned account (max **10**) |
| **Accounts** | `/accounts` | Owned X account + OAuth connect |

Observe window: about **7 days** from first start (`MENTOR_OBSERVE_DAYS`).

### Mentors vs persona vs queue

- **Mentors** = training sources on the watchlist (other X accounts you study).
- **Blended persona** = who Clipsey should **act as** — a person/creator voice from mentor posts. Not a mentor/coach/advisor.
- **Knowledge particles** = saved mentor events (with embeddings for RAG). Teach *how* to sound.
- **Home timeline** = live feed of accounts you follow. Teaches *what* to engage with right now.
- **Queue** = proposed actions awaiting human gate. Approve and reject why-notes fold into the persona brief (`toneNotes` / `avoidNotes` / `tweakHints`).

### Observe scan (cost-aware)

1. For each mentor, pull the **last ~40** timeline posts.
2. When already caught up, use X **`since_id`** so incremental scans mostly skip known tweets.
3. New posts are labeled (why-tag + reason), stored as `mentor_events`, then folded into blended + per-mentor briefs.

Manual: **/RUN OBSERVE NOW** on Mentors (streams live logs).  
Automatic: ~every **3 hours** via Railway timer + Vercel cron + GitHub Actions backup.

### Propose → approve → post

1. **/REINDEX KB** (Queue, maintenance) — backfill missing OpenAI embeddings on mentor events, **80 at a time**. RAG needs those vectors. Skip unless drafts feel off or a lot of KB was just added.
2. **/PROPOSE** — fetch connected-account **home timeline**, rank engagement opportunities, skip tweets already proposed, RAG over KB + persona, web-search fact-check the people and claims in those sources, then draft. Fact-check notes help the writer avoid false claims. They do not choose the joke or voice. If search fails, propose still drafts. Then draft:
   - up to **2** feed actions (`reply` / `repost` / `quote`)
   - **1 KB text original**, unless one is already waiting in the queue
   - **1 stream-clip original**, unless one is already waiting in the queue
3. Human reviews drafts; optional **/SAVE DRAFT**.
4. **/APPROVE** or **/REJECT** — both open why tags you can multi-select, plus an optional note. **/NEEDS WORK** is for a close draft: say what was good and why it was not good enough. That feedback updates the blended brief. Needs-work drafts are not posted.
5. **/POST LIVE** — hybrid publish via worker:
   - **API:** original posts (text or attached clip), reposts, summoned replies (you were @mentioned)
   - **Browser session:** cold replies + quotes (needs `X_COOKIES` with live `auth_token` on Railway)
   - Stream-clip posts download the Twitch/Kick source on the worker, then upload the video with the approved caption

Drafts follow the blended persona: profile, cadence, kind mix, voice traits, tone, and content mix. Emoji is a house-style prompt rule: about **30%** of recent drafts use a single fitting emoji, and a draft is required to include one when the recent rate is under that or the last **3** drafts had none. Copy is not stripped after generation.

Home-timeline API access depends on your X API tier; if the feed fetch fails, propose still drafts **original text and clip posts**.

### Original posts and stream clips

Originals are written from the mentor KB, not pasted clip titles.

- **Text originals** — RAG query around original posts / reactions, then a KB-voiced draft.
- **Clip originals** — pick one unused top clip, web-search fact-check the streamer and clip claim, then write a reaction caption. If the clip has a streamer/channel name, the caption must mention that name.
- **Twitch** — official Helix Get Clips from the web app (`TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET`). Last **7 days**, top games + Just Chatting, **English only**.
- **Kick** — worker Playwright opens [kick.com/browse/clips](https://kick.com/browse/clips), sorts **last week** by views, keeps English channels. No unofficial Kick API.
- **Safety** — drop NSFW titles/categories, adult Kick categories, and thumbnails that look like soft-porn / thirst traps. Clips longer than **140s** are skipped.
- Propose can take up to **240s** because Kick listing, thumbnail checks, and source fact-checks run in that request.

---

## How the deployed system works

```
┌─────────────────┐     cookie auth      ┌──────────────────┐
│  You / partner  │ ───────────────────► │  Vercel          │
│  browser        │                      │  apps/web        │
└─────────────────┘                      │  UI + propose UI │
                                         │  cron observe    │
                                         └────────┬─────────┘
                                                  │
         ┌────────────────────────────────────────┼──────────────────────────┐
         │                                        │                          │
         ▼                                        ▼                          ▼
┌────────────────┐                     ┌──────────────────┐        ┌─────────────────┐
│ Neon Postgres  │◄────────────────────│ Railway worker   │───────►│ Railway Bucket  │
│ mentors, events│  read/write         │ observe tick     │  S3    │ media / clips   │
│ embeddings     │                     │ publish actions  │        └─────────────────┘
│ proposals      │                     │ Kick clip browse │
│ briefs, OAuth  │                     │ HTTP :8787       │
└────────────────┘                     └────────▲─────────┘
                                                │
                                   ~3h wake + POST observe
```

| Piece | Host |
| --- | --- |
| Dashboard + most APIs (propose, approve, RAG, Twitch clip list) | Vercel (`apps/web`) |
| Observe + publish worker + Kick clip browse | Railway (`apps/worker`, Docker) |
| Database | Neon Postgres (`vector` for embeddings) |
| Media / clip attach | Railway Bucket (S3 API) + worker yt-dlp |

Worker health: `GET https://worker-production-eef425cf.up.railway.app/health`  
Authenticated worker routes need `x-clipsey-worker-key: $WORKER_SHARED_SECRET`.

### Cadence (~every 3 hours)

| Path | What |
| --- | --- |
| Railway worker (primary) | In-process timer every `WATCH_POLL_MS` (default 3h) |
| Vercel Schedule | `0 */3 * * *` → [`/api/cron/mentor-observe`](./apps/web/app/api/cron/mentor-observe/route.ts) wakes worker + `POST /brain/mentor-observe` |
| GitHub Actions (backup) | [`.github/workflows/mentor-observe-cron.yml`](./.github/workflows/mentor-observe-cron.yml) same wake + POST |
| Manual | Mentors UI → `/RUN OBSERVE NOW` |

Vercel needs **`CRON_SECRET`** (Bearer auth; falls back to `WORKER_SHARED_SECRET` if unset). GitHub needs **`WORKER_URL`** + **`WORKER_SHARED_SECRET`**.

### LLM stack

| Job | Model (env) | Default |
| --- | --- | --- |
| Propose drafts + clip captions | `OPENAI_DRAFT_MODEL` | `gpt-6.1-terra` |
| Observe labels, persona/brief refresh | `OPENAI_MODEL` | `gpt-6-luna` |
| RAG embeddings | fixed | `text-embedding-3-small` (1536-d) |

GPT-6 models require `reasoning_effort: "none"` when using custom `temperature` (handled in `@clipsey/agent`).

---

## Hosted usage (you + partner)

1. Open [https://clipsey.vercel.app](https://clipsey.vercel.app)
2. Log in with `CLIPSEY_USERS` (Vercel env)
3. **Accounts** — add owned **X** handle; **Connect X** OAuth
4. **Watchlist** — add up to **10** mentor `@handles`
5. **Mentors** — **/RUN OBSERVE NOW** (or wait for the ~3h auto scan)
6. **Knowledge** — explore particles; edit persona / knowledge as needed
7. **Queue** — **/PROPOSE** → **/APPROVE**, **/NEEDS WORK**, or **/REJECT** → **/POST LIVE**. Use **/REINDEX KB** only when embeddings are missing.

Ops detail: **[DEPLOY.md](./DEPLOY.md)**.

---

## Knowledge / training lab

Saved mentor posts become particles (colored by kind: post / quote / reply / repost). Click a particle for text, why-tag, parent context, and metrics.

The **blended persona** panel shows:

- Headline + long description  
- Voice, topics, tone, content mix, quote/reply/own-thread, avoid notes  
- Cadence + kind mix + why-tags  
- Sample hooks + evidence snippets  
- **Tweak hints** and a **learning log** (observe folds + human approve/reject why notes)

Briefs live in Neon (`mentor_briefs`). Proposals live in `mentor_action_proposals`. Event vectors live on `mentor_events.embedding`.

One-time schema helper (if Neon is missing vector / proposals table):

```bash
pnpm --filter @clipsey/db exec tsx src/push-rag-schema.ts
```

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

LLM env (web + worker):

```bash
OPENAI_API_KEY=...
OPENAI_MODEL=gpt-6-luna
OPENAI_DRAFT_MODEL=gpt-6.1-terra
```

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
| `OPENAI_API_KEY` | Required for propose, embeddings, observe labels |
| `OPENAI_MODEL` | Observe / briefs (default `gpt-6-luna`) |
| `OPENAI_DRAFT_MODEL` | Propose + captions (default `gpt-6.1-terra`) |
| `X_CLIENT_ID` / `X_CLIENT_SECRET` / `X_REDIRECT_URI` | X OAuth |
| `TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET` | Top English Twitch clips for original video posts |
| `WORKER_URL` | Also used by propose to list top Kick clips from the worker browser |
| `S3_*` | Media streaming |

### Worker (Railway)

| Key | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon |
| `WORKER_SHARED_SECRET` | Auth for worker routes |
| `OPENAI_API_KEY` / `OPENAI_MODEL` / `OPENAI_DRAFT_MODEL` | Same stack as web |
| `S3_*` / `MEDIA_ROOT` | Media + clip download for **/POST LIVE** |
| `MAX_STREAM_CLIP_DURATION_SECONDS` | Optional; stream-clip download cap (default **140**) |
| `TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET` | Optional on worker; propose lists Twitch clips from the web app |
| Kick clips | Worker opens `kick.com/browse/clips`, sorts last week by views, keeps English channels, then propose safety-checks titles + thumbnails |
| `X_COOKIES` / `YOUTUBE_COOKIES` | Netscape jars; **X_COOKIES with `auth_token` required for cold reply/quote (browser)** |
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
apps/worker          Observe + publish HTTP worker → Railway
packages/agent       Observe, RAG, propose, publish, briefs, LLM helpers
packages/db          Drizzle schema (mentor_events + embedding, mentor_action_proposals, …)
packages/media       yt-dlp / gallery-dl / ffmpeg + S3
packages/platforms   X OAuth, timelines, publish, home timeline, Twitch Helix clips, Kick browse clips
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

**Cost:** Railway worker stays awake (`sleepApplication = false`) so the in-process 3h observe timer can fire. Neon data persists. Terra is used only for draft/propose; Luna handles bulk observe labeling.

---

## V1 note (clip pipeline)

Older YouTube Shorts / X **watch → render → approve → post** code still lives under `packages/agent`, `packages/media`, and some APIs. The **UI nav is V2** (Mentors / Knowledge / Queue / Watchlist / Accounts). V2 posting is **manual from the Queue**, driven by mentor KB + home timeline, plus sourced Twitch/Kick clip originals — not the old clip autopilot.
