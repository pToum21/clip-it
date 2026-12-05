import path from "node:path";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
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
import { upsertDecisionCase } from "./decision-cases";
import {
  explainRankFactors,
  refreshSourceScorecard,
  relativeHeat,
} from "./source-scorecards";
import { winnerStyleCaptions } from "./performance-learning";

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

  // Kick off youtube + x together — don't make X wait for a long YouTube cycle.
  type OwnedRow = (typeof owned)[number];
  const scannable: OwnedRow[] = [];

  for (const account of owned) {
    if (await aborted(signal, runStartedAt)) {
      cancelled = true;
      break;
    }

    const taste = await loadTasteModel(account.id);
    await logEvent(
      db,
      account.id,
      "watch",
      llmConfigured()
        ? `llm ready · taste samples=${taste.sampleSize} · patterns=${taste.patterns.length}`
        : `llm off (set OPENAI_API_KEY) · taste samples=${taste.sampleSize} · patterns=${taste.patterns.length}`,
    );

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
    scannable.push(account);
  }

  const accountResults = cancelled
    ? []
    : await Promise.all(
        scannable.map((account) =>
          watchOwnedAccount({
            account,
            db,
            limitPerSource,
            media,
            maxDuration,
            signal,
            runStartedAt,
          }),
        ),
      );

  for (const result of accountResults) {
    discovered += result.discovered;
    createdJobs += result.createdJobs;
    skippedLong += result.skippedLong;
    if (result.cancelled) cancelled = true;
  }

  return { discovered, createdJobs, skippedLong, cancelled };
}

async function watchOwnedAccount(input: {
  account: typeof ownedAccounts.$inferSelect;
  db: ReturnType<typeof getDb>;
  limitPerSource: number;
  media: string;
  maxDuration: number;
  signal?: AbortSignal;
  runStartedAt: number;
}) {
  const { account, db, limitPerSource, media, maxDuration, signal, runStartedAt } = input;
  let discovered = 0;
  let createdJobs = 0;
  let skippedLong = 0;
  let cancelled = false;
  let accountDiscovered = 0;
  let accountJobs = 0;
  let accountSkipped = 0;

  const rates = await sourceApproveRates(account.id);
  const taste = await loadTasteModel(account.id);
  const dailyCap = Math.max(1, account.dailyCap);
  let remaining = dailyCap;
  let skippedSeen = 0;
  const platform = account.platform as "youtube" | "x";

  const watched = await db
    .select({ source: sourceAccounts })
    .from(watchlistItems)
    .innerJoin(sourceAccounts, eq(watchlistItems.sourceAccountId, sourceAccounts.id))
    .where(
      and(eq(watchlistItems.ownedAccountId, account.id), eq(sourceAccounts.platform, platform)),
    );

  if (watched.length === 0) {
    await logEvent(
      db,
      account.id,
      "watch",
      `skip ${account.handle} — no ${platform} sources on watchlist`,
    );
    return { discovered, createdJobs, skippedLong, cancelled };
  }

  // Clips this owned account already queued/reviewed — skip before probe/download.
  const seenRows = await db
    .select({
      sourceAccountId: sourcePosts.sourceAccountId,
      externalId: sourcePosts.externalId,
    })
    .from(jobs)
    .innerJoin(sourcePosts, eq(jobs.sourcePostId, sourcePosts.id))
    .where(eq(jobs.ownedAccountId, account.id));
  const seenKeys = new Set(
    seenRows.map((row) => `${row.sourceAccountId}:${row.externalId}`),
  );

  await logEvent(
    db,
    account.id,
    "watch",
    `starting — ${account.handle} · ${watched.length} ${platform} sources · peek ${limitPerSource}/source · cap ${dailyCap} · memory ${seenKeys.size} clips`,
  );

    type Candidate = {
      source: (typeof watched)[number]["source"];
      video: ListedVideo;
      durationSeconds: number | null;
      rankScore: number;
      rankWhy?: string;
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

      const freshVideos = videos.filter(
        (video) => !seenKeys.has(`${source.id}:${video.id}`),
      );
      const already = videos.length - freshVideos.length;
      if (already > 0) {
        skippedSeen += already;
        accountSkipped += already;
      }
      await logEvent(
        db,
        account.id,
        "watch",
        already > 0
          ? `listed ${source.handle} — ${videos.length} clip${videos.length === 1 ? "" : "s"} · ${already} already seen · ${freshVideos.length} new`
          : `listed ${source.handle} — ${videos.length} clip${videos.length === 1 ? "" : "s"}`,
      );

      if (freshVideos.length === 0) continue;

      // Fast pass: only skip when duration is already known & too long.
      // Unknown duration stays eligible — probed only for top picks.
      const sourceCandidates: Candidate[] = [];
      for (const video of freshVideos) {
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

        const heat = relativeHeat(
          video.engagement?.viewCount,
          source.researchJson?.scorecard,
        );
        const ranked = scoreCandidate({
          durationSeconds: duration,
          sourceApproveRate: rates.get(source.id) ?? 0.5,
          relativeHeat: heat,
          title: video.title,
          nicheTags: source.nicheTags ?? [],
          engagement: video.engagement,
          taste,
        });
        sourceCandidates.push({
          source,
          video,
          durationSeconds: duration,
          engagement: video.engagement,
          rankScore: ranked.score,
          rankWhy: explainRankFactors({
            durationSeconds: duration,
            sourceApproveRate: rates.get(source.id),
            relativeHeat: heat,
            title: video.title,
            patternHits: ranked.patternHits,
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

        const heat = relativeHeat(engagement.viewCount, source.researchJson?.scorecard);
        const ranked = scoreCandidate({
          durationSeconds,
          sourceApproveRate: rates.get(source.id) ?? 0.5,
          relativeHeat: heat,
          title: candidate.video.title,
          nicheTags: source.nicheTags ?? [],
          engagement,
          taste,
        });
        const rankScore = ranked.score;
        const rankWhy =
          candidate.rankWhy ??
          explainRankFactors({
            durationSeconds,
            sourceApproveRate: rates.get(source.id),
            relativeHeat: heat,
            title: candidate.video.title,
            patternHits: ranked.patternHits,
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

        // Defensive: early filter should have caught these; keep as safety net.
        const alreadyJobbed = await db
          .select()
          .from(jobs)
          .where(and(eq(jobs.ownedAccountId, account.id), eq(jobs.sourcePostId, postId)))
          .limit(1);
        if (alreadyJobbed.length > 0) {
          seenKeys.add(`${source.id}:${candidate.video.id}`);
          continue;
        }

        const payload: JobPayload = {
          sourcePostId: postId,
          sourceUrl: candidate.video.url,
          title: candidate.video.title,
          caption: candidate.video.title,
          durationSeconds: durationSeconds ?? undefined,
          rankScore,
          rankWhy,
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

        seenKeys.add(`${source.id}:${candidate.video.id}`);
        createdJobs += 1;
        accountJobs += 1;
        remaining -= 1;
        tookFromSource += 1;

        await upsertDecisionCase({
          jobId: job.id,
          ownedAccountId: account.id,
          sourceAccountId: source.id,
          patch: {
            sourceHandle: source.handle,
            sourcePlatform: source.platform,
            nicheTags: source.nicheTags ?? [],
            title: candidate.video.title,
            durationSeconds,
            sourceViews: engagement.viewCount,
            sourceLikes: engagement.likeCount,
            relativeHeat: heat,
            rankScore,
            rankWhy,
            platform: account.platform,
          },
        });

        await logEvent(
          db,
          account.id,
          "watch",
          `queued ${source.handle} — ${(candidate.video.title ?? "clip").slice(0, 80)} (${dailyCap - remaining}/${dailyCap})`,
        );
        // Overlap download/edit across up to JOB_CONCURRENCY clips.
        await pool.run(() => processJob(db, job.id, media, signal, maxDuration));
      }

      try {
        await refreshSourceScorecard(source.id);
      } catch (err) {
        console.warn("[clipsey] source scorecard refresh failed", source.handle, err);
      }

      await pool.drain();
      if (await aborted(signal, runStartedAt)) cancelled = true;
    }

  await logEvent(
    db,
    account.id,
    "watch",
    cancelled
      ? `watch cancelled — sources=${watched.length}, newPosts=${accountDiscovered}, jobs=${accountJobs}, skippedSeen=${skippedSeen}, skippedLong=${accountSkipped}`
      : `watch cycle done — sources=${watched.length}, newPosts=${accountDiscovered}, jobs=${accountJobs}, skippedSeen=${skippedSeen}, skippedLong=${skippedLong}`,
  );

  return { discovered, createdJobs, skippedLong, cancelled };
}

async function draftCaptionInBackground(input: {
  db: ReturnType<typeof getDb>;
  jobId: string;
  ownedAccountId: string;
  title: string;
  platform: string;
  identity: (typeof ownedAccounts.$inferSelect)["identityPack"];
  engagement: JobPayload["engagement"];
}) {
  try {
    const taste = await loadTasteModel(input.ownedAccountId);
    const { styleExamples } = await winnerStyleCaptions(input.ownedAccountId, 5);
    const copy = await rewriteClipCopy({
      title: input.title,
      platform: input.platform,
      identity: input.identity,
      patterns: taste.patterns.map((p) => p.hypothesis),
      styleExamples,
      engagement: input.engagement,
    });
    if (!copy) {
      await logEvent(
        input.db,
        input.ownedAccountId,
        "llm",
        "caption fallback — empty/error or too similar to source (edit on /HISTORY before post)",
      );
      return;
    }

    const [fresh] = await input.db.select().from(jobs).where(eq(jobs.id, input.jobId)).limit(1);
    if (!fresh) return;
    // Apply while awaiting approval, or repair approved-but-not-posted rows that
    // still carry the original title (Approvals used to overwrite LLM drafts).
    const posted = Boolean(fresh.payload.publishedExternalId);
    const canWrite =
      fresh.state === "awaiting_approval" ||
      (fresh.state === "published" && !posted && !fresh.payload.llm?.captionEdited);
    if (!canWrite) return;

    await input.db
      .update(jobs)
      .set({
        payload: {
          ...fresh.payload,
          caption: copy.caption,
          hook: copy.hook,
          llm: {
            ...(fresh.payload.llm ?? {}),
            model: copy.model,
            captionGenerated: true,
            reason: copy.reason,
          },
        },
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, input.jobId));

    await upsertDecisionCase({
      jobId: input.jobId,
      ownedAccountId: input.ownedAccountId,
      patch: {
        caption: copy.caption,
        hook: copy.hook,
        captionReason: copy.reason,
        captionEdited: false,
      },
    });

    await logEvent(
      input.db,
      input.ownedAccountId,
      "llm",
      `caption drafted (${copy.model}) — ${copy.hook}`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await logEvent(
      input.db,
      input.ownedAccountId,
      "llm",
      `caption background failed — ${message.slice(0, 120)}`,
    );
  }
}

function jobTimeoutMs() {
  // Keep per-clip hangs short — one wedged yt-dlp used to freeze the whole watch bar.
  const raw = Number(process.env.JOB_TIMEOUT_MS ?? 90_000);
  return Number.isFinite(raw) && raw >= 30_000 ? raw : 90_000;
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

    // Hit Approvals as soon as the render exists. Caption LLM runs in the
    // background so OpenAI latency doesn't stall download/edit throughput.
    // Taste learning still comes from your approve/reject on the clip itself.
    const caption = job.payload.caption ?? job.payload.title ?? "clip";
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
          hook: job.payload.hook,
          llm: job.payload.llm,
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

    if (!llmConfigured()) {
      await logEvent(
        db,
        owned.id,
        "llm",
        "caption skipped — OPENAI_API_KEY missing on worker",
      );
    } else {
      void draftCaptionInBackground({
        db,
        jobId: job.id,
        ownedAccountId: owned.id,
        title: job.payload.title ?? caption,
        platform: owned.platform,
        identity: owned.identityPack,
        engagement,
      });
    }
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
    const botBlocked = /sign in to confirm|not a bot|cookies-from-browser/i.test(message);
    const noVideo = /no video could be found in this tweet/i.test(message);
    // Soft-skip audio gaps — don't hard-fail the queue; next watch can retry.
    const noAudio =
      /^skipped — tweet audio/i.test(message) ||
      /skipped — mux produced no (usable )?audio/i.test(message) ||
      /cannot render — source file has no (usable )?audio/i.test(message) ||
      /ffmpeg finished but render has no (usable )?audio/i.test(message) ||
      /without an audio track/i.test(message) ||
      /no usable audio/i.test(message);
    const softSkip = noVideo || noAudio;
    const friendly = botBlocked
      ? `YouTube bot-check — refresh YOUTUBE_COOKIES on Railway (export a fresh Netscape jar from a signed-in browser).`
      : noVideo
        ? `skipped — tweet has no downloadable video`
        : noAudio
          ? `skipped — no usable audio (will retry on next watch)`
          : message;

    if (noAudio) {
      // Drop the row so the next watch can re-queue once audio download works.
      await db.delete(jobs).where(eq(jobs.id, job.id));
      await logEvent(
        db,
        owned.id,
        "watch",
        `skip no-audio (cleared for retry) — ${(job.payload.title ?? job.id).slice(0, 80)}`,
      );
      return;
    }

    await db
      .update(jobs)
      .set({ state: "failed", error: friendly, updatedAt: new Date() })
      .where(eq(jobs.id, job.id));
    await logEvent(
      db,
      owned.id,
      softSkip ? "watch" : "job_error",
      botBlocked
        ? `download blocked by YouTube bot-check — refresh YOUTUBE_COOKIES · ${(job.payload.title ?? job.id).slice(0, 60)}`
        : noVideo
          ? `skip no-video tweet — ${(job.payload.title ?? job.id).slice(0, 80)}`
          : `job ${job.id} failed: ${message}`,
    );
  }
}

/** Mark wedged download/edit rows failed after worker crash/redeploy. */
export async function failStaleInFlightJobs(maxAgeMs = 6 * 60_000) {
  const db = getDb();
  const cutoff = new Date(Date.now() - maxAgeMs);
  const stale = await db
    .update(jobs)
    .set({
      state: "failed",
      error: "stale — worker restarted or hung past timeout",
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(jobs.state, ["detected", "ranked", "downloading", "editing"]),
        lt(jobs.updatedAt, cutoff),
      ),
    )
    .returning({ id: jobs.id });

  if (stale.length > 0) {
    await db.insert(agentEvents).values({
      kind: "watch",
      message: `cleared ${stale.length} stale in-flight job(s)`,
    });
  }
  return stale.length;
}

export async function processPendingJobs(limit = 5, repoRoot?: string, signal?: AbortSignal) {
  const db = getDb();
  const media = mediaRoot(repoRoot ?? resolveRepoRoot());
  const maxDuration = Number(process.env.MAX_CLIP_DURATION_SECONDS ?? MAX_CLIP_DURATION_SECONDS);
  // Never resume mid-flight downloading/editing — those are either live in this
  // process or zombies from a prior crash (cleaned by failStaleInFlightJobs).
  const pending = await db
    .select()
    .from(jobs)
    .where(inArray(jobs.state, ["detected", "ranked"]))
    .limit(limit);

  for (const job of pending) {
    if (signal?.aborted) break;
    await processJob(db, job.id, media, signal, maxDuration);
  }
  return pending.length;
}
