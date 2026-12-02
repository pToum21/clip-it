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
  listYoutubeChannelVideos,
  mediaRoot,
  objectStorageEnabled,
  probeYoutubeMeta,
  repurposeClip,
  uploadFileToStorage,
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

    const watched = await db
      .select({ source: sourceAccounts })
      .from(watchlistItems)
      .innerJoin(sourceAccounts, eq(watchlistItems.sourceAccountId, sourceAccounts.id))
      .where(
        and(eq(watchlistItems.ownedAccountId, account.id), eq(sourceAccounts.platform, "youtube")),
      );

    if (watched.length === 0) continue;

    await logEvent(
      db,
      account.id,
      "watch",
      `starting — ${account.handle} · ${watched.length} youtube sources · peek ${limitPerSource}/source · cap ${dailyCap}`,
    );

    type Candidate = {
      source: (typeof watched)[number]["source"];
      video: Awaited<ReturnType<typeof listYoutubeChannelVideos>>[number];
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

      let videos;
      try {
        videos = await listYoutubeChannelVideos(
          source.handle,
          limitPerSource,
          "shorts",
          signal,
        );
        await logEvent(
          db,
          account.id,
          "watch",
          `listed ${source.handle} — ${videos.length} short${videos.length === 1 ? "" : "s"}`,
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
        // Always refresh meta for selected clips so Approvals shows real engagement
        try {
          const meta = await probeYoutubeMeta(candidate.video.url);
          if (meta.durationSeconds != null) durationSeconds = meta.durationSeconds;
          engagement = { ...engagement, ...meta.engagement };
        } catch {
          // continue with what we have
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
          `editing ${source.handle} — ${(candidate.video.title ?? "clip").slice(0, 80)} (${dailyCap - remaining}/${dailyCap})`,
        );
        await processJob(db, job.id, media, signal);
      }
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

async function processJob(
  db: ReturnType<typeof getDb>,
  jobId: string,
  media: string,
  signal?: AbortSignal,
) {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
  if (!job) return;

  const [owned] = await db
    .select()
    .from(ownedAccounts)
    .where(eq(ownedAccounts.id, job.ownedAccountId))
    .limit(1);
  if (!owned) return;

  try {
    if (signal?.aborted) throw new Error("aborted");

    await db.update(jobs).set({ state: "downloading", updatedAt: new Date() }).where(eq(jobs.id, job.id));

    const rawDir = path.join(media, "raw", job.id);
    const sourceUrl = job.payload.sourceUrl;
    if (!sourceUrl) throw new Error("missing sourceUrl");

    // Backfill engagement if missing (older in-flight jobs / failed probes)
    let engagement = job.payload.engagement;
    if (!engagement?.viewCount) {
      try {
        const meta = await probeYoutubeMeta(sourceUrl);
        engagement = {
          ...engagement,
          ...meta.engagement,
          fetchedAt: new Date().toISOString(),
        };
      } catch {
        // leave empty
      }
    }

    const rawPath = await downloadYoutubeVideo(sourceUrl, rawDir, "source", signal);

    await db
      .update(jobs)
      .set({
        state: "editing",
        payload: { ...job.payload, engagement, rawPath },
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, job.id));

    const renderDir = path.join(media, "renders", job.id);
    const renderPath = await repurposeClip({
      rawPath,
      outDir: renderDir,
      basename: "render",
      identity: owned.identityPack,
      signal,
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
      `render ready (score=${job.payload.rankScore?.toFixed?.(2) ?? "?"}) ${job.payload.title ?? job.id}`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/^aborted$/i.test(message) || signal?.aborted) {
      await db
        .update(jobs)
        .set({ state: "failed", error: "cancelled", updatedAt: new Date() })
        .where(eq(jobs.id, job.id));
      await logEvent(db, owned.id, "watch", `job ${job.id} cancelled`);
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
  const pending = await db
    .select()
    .from(jobs)
    .where(inArray(jobs.state, ["detected", "ranked", "downloading", "editing"]))
    .limit(limit);

  for (const job of pending) {
    if (signal?.aborted) break;
    await processJob(db, job.id, media, signal);
  }
  return pending.length;
}
