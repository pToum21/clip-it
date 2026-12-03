import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { MAX_CLIP_DURATION_SECONDS } from "@clipsey/shared";
import {
  agentEvents,
  getDb,
  jobs,
  ownedAccounts,
  sourceAccounts,
  sourcePosts,
  watchlistItems,
  type JobPayload,
} from "@clipsey/db";
import {
  downloadYoutubeVideo,
  listPlatformVideos,
  mediaRoot,
  objectStorageEnabled,
  probeYoutubeMeta,
  repurposeClip,
  uploadFileToStorage,
  type ListedVideo,
  type VideoEngagement,
} from "@clipsey/media";
import { loadTasteModel, recordOutcome, scoreCandidate, sourceApproveRates } from "./learning";
import { llmConfigured, rewriteClipCopy } from "./llm";
import { humanizeWatchError } from "./watch-errors";
import { isWatchStopRequested } from "./watch-control";

function resolveRepoRoot() {
  return process.env.CLIPSEY_ROOT ?? process.cwd();
}

async function aborted(signal?: AbortSignal, runStartedAt?: number) {
  if (signal?.aborted) return true;
  if (runStartedAt) return isWatchStopRequested(runStartedAt);
  return false;
}

async function logEvent(
  db: ReturnType<typeof getDb>,
  ownedAccountId: string | null | undefined,
  kind: string,
  message: string,
) {
  await db.insert(agentEvents).values({
    ownedAccountId: ownedAccountId ?? null,
    kind,
    message,
  });
}

export async function runWatchCycle(options?: {
  ownedAccountId?: string;
  limitPerSource?: number;
  repoRoot?: string;
  signal?: AbortSignal;
  runStartedAt?: number;
}) {
  const db = getDb();
  const limitPerSource = options?.limitPerSource ?? Number(process.env.LIMIT_PER_SOURCE ?? 20);
  const media = mediaRoot(options?.repoRoot ?? resolveRepoRoot());
  const maxDuration = Number(process.env.MAX_CLIP_DURATION_SECONDS ?? MAX_CLIP_DURATION_SECONDS);
  const signal = options?.signal;
  const runStartedAt = options?.runStartedAt ?? Date.now();

  const owned = options?.ownedAccountId
    ? await db.select().from(ownedAccounts).where(eq(ownedAccounts.id, options.ownedAccountId))
    : await db.select().from(ownedAccounts);

  let createdJobs = 0;
  let discovered = 0;
  let skippedLong = 0;
  let cancelled = false;

  for (const account of owned) {
    if (await aborted(signal, runStartedAt)) {
      cancelled = true;
      break;
    }

    let accountDiscovered = 0;
    let accountJobs = 0;
    let accountSkipped = 0;
    const rates = await sourceApproveRates(account.id);
    const taste = await loadTasteModel(account.id);
    const dailyCap = Math.max(1, account.dailyCap);
    let remaining = dailyCap;

    await logEvent(
      db,
      account.id,
      "watch",
      llmConfigured()
        ? `llm ready · taste samples=${taste.sampleSize} · patterns=${taste.patterns.length}`
        : `llm off (set OPENAI_API_KEY) · taste samples=${taste.sampleSize} · patterns=${taste.patterns.length}`,
    );

    // Watch sources that match this owned account's platform (youtube or x for now).
    const platform = account.platform;
    if (platform !== "youtube" && platform !== "x") {
      await logEvent(
        db,
        account.id,
        "watch",
        `skip ${account.handle} — watch scan not wired for ${platform} yet`,
      );
      continue;
    }

    const watched = await db
      .select({ source: sourceAccounts })
      .from(watchlistItems)
      .innerJoin(sourceAccounts, eq(watchlistItems.sourceAccountId, sourceAccounts.id))
      .where(
        and(eq(watchlistItems.ownedAccountId, account.id), eq(sourceAccounts.platform, platform)),
      );

    if (watched.length === 0) continue;

    await logEvent(
      db,
      account.id,
      "watch",
      `starting — ${account.handle} · ${watched.length} ${platform} sources · peek ${limitPerSource}/source · cap ${dailyCap}`,
    );

    type Candidate = {
      source: (typeof watched)[number]["source"];
      video: ListedVideo;
      durationSeconds: number | null;
      rankScore: number;
      engagement?: VideoEngagement;
    };

    let sourceIndex = 0;

    for (const { source } of watched) {
      if ((await aborted(signal, runStartedAt)) || remaining <= 0) {
        if (await aborted(signal, runStartedAt)) cancelled = true;
        break;
      }

      sourceIndex += 1;
      await logEvent(
        db,
        account.id,
        "watch",
        `listing ${source.handle} (${sourceIndex}/${watched.length})…`,
      );

      let videos: ListedVideo[];
      try {
        videos = await listPlatformVideos(platform, source.handle, limitPerSource, signal);
        await logEvent(
          db,
          account.id,
          "watch",
          `listed ${source.handle} — ${videos.length} clip${videos.length === 1 ? "" : "s"}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/^aborted$/i.test(msg) || signal?.aborted) {
          cancelled = true;
          break;
        }
        await logEvent(
          db,
          account.id,
          "watch_error",
          humanizeWatchError(source.handle, msg),
        );
        continue;
      }

      if (await aborted(signal, runStartedAt)) {
        cancelled = true;
        break;
      }

      // Fast pass: only skip when duration is already known & too long.
      // Unknown duration stays eligible — probed only for top picks.
      const sourceCandidates: Candidate[] = [];
      for (const video of videos) {
        const duration = video.durationSeconds ?? null;
        if (duration != null && duration > maxDuration) {
          skippedLong += 1;
          accountSkipped += 1;
          await recordOutcome({
            ownedAccountId: account.id,
            sourceAccountId: source.id,
            action: "skip_long",
            label: video.title,
            durationSeconds: duration,
            features: {
              url: video.url,
              reason: `duration ${duration}s > ${maxDuration}s`,
              nicheTags: source.nicheTags ?? [],
            },
          });
          continue;
        }

        sourceCandidates.push({
          source,
          video,
          durationSeconds: duration,
          engagement: video.engagement,
          rankScore: scoreCandidate({
            durationSeconds: duration,
            sourceApproveRate: rates.get(source.id) ?? 0.5,
            title: video.title,
            nicheTags: source.nicheTags ?? [],
            engagement: video.engagement,
            taste,
          }),
        });
      }

      sourceCandidates.sort((a, b) => b.rankScore - a.rankScore);
      const maxPerSource = Math.max(1, Math.ceil(dailyCap / Math.max(watched.length, 1)));
      let tookFromSource = 0;
      const pool = createJobPool(jobConcurrency());

      // Process best clips from this source now so Approvals fills while we keep scanning
      for (const candidate of sourceCandidates) {
        if (
          (await aborted(signal, runStartedAt)) ||
          remaining <= 0 ||
          tookFromSource >= maxPerSource
        ) {
          if (await aborted(signal, runStartedAt)) cancelled = true;
          break;
        }

        let durationSeconds = candidate.durationSeconds;
        let engagement = candidate.engagement ?? {};
        // Only re-probe when listing left duration/views blank (saves a full yt-dlp round-trip).
        const needsProbe =
          durationSeconds == null ||
          (engagement.viewCount == null && engagement.likeCount == null);
        if (needsProbe) {
          try {
            const meta = await probeYoutubeMeta(candidate.video.url);
            if (meta.durationSeconds != null) durationSeconds = meta.durationSeconds;
            engagement = { ...engagement, ...meta.engagement };
          } catch {
            // continue with what we have
          }
        }

        if (durationSeconds != null && durationSeconds > maxDuration) {
          skippedLong += 1;
          accountSkipped += 1;
          await recordOutcome({
            ownedAccountId: account.id,
            sourceAccountId: source.id,
            action: "skip_long",
            label: candidate.video.title,
            durationSeconds,
            features: {
              url: candidate.video.url,
              reason: `duration ${durationSeconds}s > ${maxDuration}s`,
              nicheTags: source.nicheTags ?? [],
              engagement,
            },
          });
          continue;
        }

        const rankScore = scoreCandidate({
          durationSeconds,
          sourceApproveRate: rates.get(source.id) ?? 0.5,
          title: candidate.video.title,
          nicheTags: source.nicheTags ?? [],
          engagement,
          taste,
        });

        const statsJson = {
          ...engagement,
          fetchedAt: new Date().toISOString(),
        };

        const existing = await db
          .select()
          .from(sourcePosts)
          .where(
            and(
              eq(sourcePosts.sourceAccountId, source.id),
              eq(sourcePosts.externalId, candidate.video.id),
            ),
          )
          .limit(1);

        let postId = existing[0]?.id;
        if (!postId) {
          const [inserted] = await db
            .insert(sourcePosts)
            .values({
              sourceAccountId: source.id,
              externalId: candidate.video.id,
              url: candidate.video.url,
              title: candidate.video.title,
              caption: candidate.video.title,
              durationSeconds: durationSeconds ?? undefined,
              postedAt: candidate.video.postedAt ? new Date(candidate.video.postedAt) : null,
              statsJson,
            })
            .returning();
          postId = inserted.id;
          discovered += 1;
          accountDiscovered += 1;
        } else {
          await db
            .update(sourcePosts)
            .set({
              statsJson,
              durationSeconds: durationSeconds ?? existing[0]?.durationSeconds,
            })
            .where(eq(sourcePosts.id, postId));
        }

        const alreadyJobbed = await db
          .select()
          .from(jobs)
          .where(and(eq(jobs.ownedAccountId, account.id), eq(jobs.sourcePostId, postId)))
          .limit(1);
        if (alreadyJobbed.length > 0) continue;

        const payload: JobPayload = {
          sourcePostId: postId,
          sourceUrl: candidate.video.url,
          title: candidate.video.title,
          caption: candidate.video.title,
          durationSeconds: durationSeconds ?? undefined,
          rankScore,
          engagement: statsJson,
          edit: {
            cropZoom: account.identityPack.cropZoom,
            hookTrimSeconds: account.identityPack.hookTrimSeconds,
            captionColor: account.identityPack.captionColor,
          },
        };

        const [job] = await db
          .insert(jobs)
          .values({
            ownedAccountId: account.id,
            sourceAccountId: source.id,
            sourcePostId: postId,
            state: "ranked",
            payload,
          })
          .returning();

        createdJobs += 1;
        accountJobs += 1;
        remaining -= 1;
        tookFromSource += 1;

        await logEvent(
          db,
          account.id,
          "watch",
          `queued ${source.handle} — ${(candidate.video.title ?? "clip").slice(0, 80)} (${dailyCap - remaining}/${dailyCap})`,
        );
        // Overlap download/edit across up to JOB_CONCURRENCY clips.
        await pool.run(() => processJob(db, job.id, media, signal, maxDuration));
      }

      await pool.drain();
      if (await aborted(signal, runStartedAt)) cancelled = true;
    }

    await logEvent(
      db,
      account.id,
      "watch",
      cancelled
        ? `watch cancelled — sources=${watched.length}, newPosts=${accountDiscovered}, jobs=${accountJobs}, skippedLong=${accountSkipped}`
        : `watch cycle done — sources=${watched.length}, newPosts=${accountDiscovered}, jobs=${accountJobs}, skippedLong=${accountSkipped}`,
    );
  }

  return { discovered, createdJobs, skippedLong, cancelled };
}

function jobTimeoutMs() {
  const raw = Number(process.env.JOB_TIMEOUT_MS ?? 240_000);
  return Number.isFinite(raw) && raw > 30_000 ? raw : 240_000;
}

function jobConcurrency() {
  const raw = Number(process.env.JOB_CONCURRENCY ?? 2);
  return Number.isFinite(raw) ? Math.max(1, Math.min(3, Math.floor(raw))) : 2;
}

/** Run up to `limit` async tasks at once (overlap download/ffmpeg). */
function createJobPool(limit: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  const pending = new Set<Promise<unknown>>();

  return {
    /** Acquire a slot and start `fn`; returns once started (not when finished). */
    async run(fn: () => Promise<void>) {
      if (active >= limit) {
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
      active += 1;
      const task = fn().finally(() => {
        active -= 1;
        pending.delete(task);
        waiters.shift()?.();
      });
      pending.add(task);
    },
    async drain() {
      await Promise.all([...pending]);
    },
  };
}

function linkJobSignal(parent?: AbortSignal, timeoutMs = jobTimeoutMs()) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!parent) return { signal: timeout as AbortSignal, timedOut: () => timeout.aborted };
  const linked = AbortSignal.any([parent, timeout]);
  return {
    signal: linked,
    timedOut: () => timeout.aborted && !parent.aborted,
  };
}

async function processJob(
  db: ReturnType<typeof getDb>,
  jobId: string,
  media: string,
  signal?: AbortSignal,
  maxDurationSeconds?: number,
) {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
  if (!job) return;

  const [owned] = await db
    .select()
    .from(ownedAccounts)
    .where(eq(ownedAccounts.id, job.ownedAccountId))
    .limit(1);
  if (!owned) return;

  const started = Date.now();
  const maxDuration =
    maxDurationSeconds ?? Number(process.env.MAX_CLIP_DURATION_SECONDS ?? MAX_CLIP_DURATION_SECONDS);
  const linked = linkJobSignal(signal);
  const jobSignal = linked.signal;

  try {
    if (jobSignal.aborted) throw new Error("aborted");

    await db.update(jobs).set({ state: "downloading", updatedAt: new Date() }).where(eq(jobs.id, job.id));

    const rawDir = path.join(media, "raw", job.id);
    const sourceUrl = job.payload.sourceUrl;
    if (!sourceUrl) throw new Error("missing sourceUrl");

    // Prefer engagement captured at ranking time — skip a second yt-dlp probe.
    const engagement = job.payload.engagement ?? {};

    const title = (job.payload.title ?? "clip").slice(0, 70);
    await logEvent(db, owned.id, "watch", `downloading — ${title}`);
    const rawPath = await downloadYoutubeVideo(sourceUrl, rawDir, "source", jobSignal, {
      maxDurationSeconds: maxDuration,
    });
    await logEvent(
      db,
      owned.id,
      "watch",
      `download ok (${Math.round((Date.now() - started) / 1000)}s) — ${title}`,
    );

    await db
      .update(jobs)
      .set({
        state: "editing",
        payload: { ...job.payload, engagement, rawPath },
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, job.id));

    await logEvent(db, owned.id, "watch", `ffmpeg — ${title}`);
    const renderDir = path.join(media, "renders", job.id);
    const renderPath = await repurposeClip({
      rawPath,
      outDir: renderDir,
      basename: "render",
      identity: owned.identityPack,
      signal: jobSignal,
    });

    let renderKey: string | undefined;
    if (objectStorageEnabled()) {
      const uploaded = await uploadFileToStorage({
        key: `renders/${job.id}/render.mp4`,
        filePath: renderPath,
        contentType: "video/mp4",
      });
      renderKey = uploaded?.key;
    }

    // LLM caption/hook in owned-account voice (falls back to source title)
    let caption = job.payload.caption ?? job.payload.title ?? "clip";
    let hook = job.payload.hook;
    let llmMeta = job.payload.llm;
    if (!llmConfigured()) {
      await logEvent(
        db,
        owned.id,
        "llm",
        "caption skipped — OPENAI_API_KEY missing on worker",
      );
    } else {
      const taste = await loadTasteModel(owned.id);
      const copy = await rewriteClipCopy({
        title: job.payload.title ?? caption,
        platform: owned.platform,
        identity: owned.identityPack,
        patterns: taste.patterns.map((p) => p.hypothesis),
        engagement,
      });
      if (copy) {
        caption = copy.caption;
        hook = copy.hook;
        llmMeta = { model: copy.model, captionGenerated: true };
        await logEvent(
          db,
          owned.id,
          "llm",
          `caption drafted (${copy.model}) — ${copy.hook}`,
        );
      } else {
        await logEvent(db, owned.id, "llm", "caption fallback — model returned empty/error");
      }
    }

    await db
      .update(jobs)
      .set({
        state: "awaiting_approval",
        payload: {
          ...job.payload,
          engagement,
          rawPath,
          renderPath,
          renderKey,
          previewUrl: `/api/media/${job.id}/render`,
          caption,
          hook,
          llm: llmMeta,
        },
        updatedAt: new Date(),
        error: null,
      })
      .where(eq(jobs.id, job.id));

    await logEvent(
      db,
      owned.id,
      "render",
      `render ready (${Math.round((Date.now() - started) / 1000)}s, score=${job.payload.rankScore?.toFixed?.(2) ?? "?"}) ${job.payload.title ?? job.id}`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const timedOut = linked.timedOut();
    if (timedOut || /timeout|aborted.*timeout/i.test(message)) {
      await db
        .update(jobs)
        .set({
          state: "failed",
          error: `timed out after ${Math.round(jobTimeoutMs() / 1000)}s`,
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));
      await logEvent(
        db,
        owned.id,
        "job_error",
        `job timed out after ${Math.round(jobTimeoutMs() / 1000)}s — ${(job.payload.title ?? job.id).slice(0, 80)}`,
      );
      return;
    }
    if (/^aborted$/i.test(message) || signal?.aborted || jobSignal.aborted) {
      await db
        .update(jobs)
        .set({ state: "failed", error: "cancelled", updatedAt: new Date() })
        .where(eq(jobs.id, job.id));
      await logEvent(db, owned.id, "watch", `job ${job.id} cancelled`);
      return;
    }
    // yt-dlp match-filter rejection for long VODs
    if (/does not pass filter|match.filter|unsupported url/i.test(message)) {
      await db
        .update(jobs)
        .set({
          state: "failed",
          error: `skipped — over ${maxDuration}s or filtered`,
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));
      await logEvent(
        db,
        owned.id,
        "watch",
        `skipped long/filtered — ${(job.payload.title ?? job.id).slice(0, 80)}`,
      );
      return;
    }
    await db
      .update(jobs)
      .set({ state: "failed", error: message, updatedAt: new Date() })
      .where(eq(jobs.id, job.id));
    await logEvent(db, owned.id, "job_error", `job ${job.id} failed: ${message}`);
  }
}

export async function processPendingJobs(limit = 5, repoRoot?: string, signal?: AbortSignal) {
  const db = getDb();
  const media = mediaRoot(repoRoot ?? resolveRepoRoot());
  const maxDuration = Number(process.env.MAX_CLIP_DURATION_SECONDS ?? MAX_CLIP_DURATION_SECONDS);
  const pending = await db
    .select()
    .from(jobs)
    .where(inArray(jobs.state, ["detected", "ranked", "downloading", "editing"]))
    .limit(limit);

  for (const job of pending) {
    if (signal?.aborted) break;
    await processJob(db, job.id, media, signal, maxDuration);
  }
  return pending.length;
}
