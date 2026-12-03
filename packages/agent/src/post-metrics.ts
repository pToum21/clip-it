import { and, desc, eq, sql } from "drizzle-orm";
import {
  agentEvents,
  getDb,
  jobs,
  ownedAccounts,
  type JobPayload,
} from "@clipsey/db";
import { fetchXPostMetrics, fetchYoutubeVideoMetrics } from "@clipsey/platforms";

export type OwnedPerformanceSnapshot = NonNullable<JobPayload["ownedPerformance"]>;

export type SyncOwnedPostMetricsResult = {
  checked: number;
  refreshed: number;
  skippedFresh: number;
  skippedNoAuth: number;
  errors: Array<{ jobId: string; error: string }>;
};

function isStale(fetchedAt: string | undefined, staleMinutes: number) {
  if (!fetchedAt) return true;
  const t = Date.parse(fetchedAt);
  if (!Number.isFinite(t)) return true;
  return Date.now() - t >= staleMinutes * 60_000;
}

function pushHistory(
  prev: JobPayload["ownedPerformance"] | undefined,
  next: OwnedPerformanceSnapshot,
): OwnedPerformanceSnapshot {
  const point = {
    fetchedAt: next.fetchedAt!,
    viewCount: next.viewCount,
    likeCount: next.likeCount,
    commentCount: next.commentCount,
    replyCount: next.replyCount,
    repostCount: next.repostCount,
    impressionCount: next.impressionCount,
  };
  const history = [...(prev?.history ?? []), point].slice(-12);
  return { ...next, history };
}

/**
 * Pull X / YouTube public stats for posted jobs into job.payload.ownedPerformance.
 * Used by /metrics refresh and the worker sync tick.
 */
export async function syncOwnedPostMetrics(input?: {
  ownedAccountId?: string;
  limit?: number;
  staleMinutes?: number;
  force?: boolean;
}): Promise<SyncOwnedPostMetricsResult> {
  const db = getDb();
  const limit = Math.max(1, Math.min(input?.limit ?? 40, 100));
  const staleMinutes = input?.staleMinutes ?? 30;
  const force = Boolean(input?.force);

  const rows = await db
    .select({
      job: jobs,
      owned: ownedAccounts,
    })
    .from(jobs)
    .innerJoin(ownedAccounts, eq(jobs.ownedAccountId, ownedAccounts.id))
    .where(
      and(
        eq(jobs.state, "published"),
        input?.ownedAccountId
          ? eq(jobs.ownedAccountId, input.ownedAccountId)
          : undefined,
        sql`${jobs.payload}->>'publishedExternalId' is not null`,
        sql`${jobs.payload}->>'publishedExternalId' <> ''`,
      ),
    )
    .orderBy(desc(jobs.updatedAt))
    .limit(limit);

  const result: SyncOwnedPostMetricsResult = {
    checked: rows.length,
    refreshed: 0,
    skippedFresh: 0,
    skippedNoAuth: 0,
    errors: [],
  };

  for (const { job, owned } of rows) {
    const externalId = job.payload.publishedExternalId?.trim();
    if (!externalId) continue;

    if (!force && !isStale(job.payload.ownedPerformance?.fetchedAt, staleMinutes)) {
      result.skippedFresh += 1;
      continue;
    }

    if (!owned.oauthTokens?.accessToken) {
      result.skippedNoAuth += 1;
      continue;
    }

    try {
      const fetchedAt = new Date().toISOString();
      let snapshot: OwnedPerformanceSnapshot;
      let nextTokens = owned.oauthTokens;

      if (owned.platform === "x") {
        const { metrics, tokens } = await fetchXPostMetrics({
          tokens: owned.oauthTokens,
          postId: externalId,
        });
        nextTokens = tokens;
        snapshot = pushHistory(job.payload.ownedPerformance, {
          likeCount: metrics.likeCount,
          replyCount: metrics.replyCount,
          commentCount: metrics.replyCount,
          repostCount: metrics.repostCount,
          quoteCount: metrics.quoteCount,
          impressionCount: metrics.impressionCount,
          bookmarkCount: metrics.bookmarkCount,
          // X impressions ≈ reach; use as viewCount when present
          viewCount: metrics.impressionCount,
          fetchedAt,
        });
      } else if (owned.platform === "youtube") {
        const { metrics, tokens } = await fetchYoutubeVideoMetrics({
          tokens: owned.oauthTokens,
          videoId: externalId,
        });
        nextTokens = tokens;
        snapshot = pushHistory(job.payload.ownedPerformance, {
          viewCount: metrics.viewCount,
          likeCount: metrics.likeCount,
          commentCount: metrics.commentCount,
          fetchedAt,
        });
      } else {
        continue;
      }

      await db
        .update(jobs)
        .set({
          payload: {
            ...job.payload,
            ownedPerformance: snapshot,
          },
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));

      if (
        nextTokens.accessToken !== owned.oauthTokens.accessToken ||
        nextTokens.refreshToken !== owned.oauthTokens.refreshToken ||
        nextTokens.expiryDate !== owned.oauthTokens.expiryDate
      ) {
        await db
          .update(ownedAccounts)
          .set({ oauthTokens: nextTokens, updatedAt: new Date() })
          .where(eq(ownedAccounts.id, owned.id));
      }

      result.refreshed += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push({ jobId: job.id, error: message.slice(0, 200) });
      await db.insert(agentEvents).values({
        ownedAccountId: owned.id,
        kind: "metrics_error",
        message: `owned metrics sync failed for ${job.id}: ${message.slice(0, 160)}`,
      });
    }
  }

  if (result.refreshed > 0) {
    await db.insert(agentEvents).values({
      ownedAccountId: input?.ownedAccountId ?? rows[0]?.owned.id ?? null,
      kind: "metrics",
      message: `owned post metrics refreshed=${result.refreshed} checked=${result.checked}`,
    });
  }

  return result;
}

/** Aggregate owned post performance for /metrics. */
export async function computePostedPerformance(ownedAccountId?: string) {
  const db = getDb();
  const rows = await db
    .select({
      payload: jobs.payload,
      platform: ownedAccounts.platform,
      handle: ownedAccounts.handle,
      updatedAt: jobs.updatedAt,
      id: jobs.id,
      title: sql<string>`coalesce(${jobs.payload}->>'title','')`,
    })
    .from(jobs)
    .innerJoin(ownedAccounts, eq(jobs.ownedAccountId, ownedAccounts.id))
    .where(
      and(
        eq(jobs.state, "published"),
        ownedAccountId ? eq(jobs.ownedAccountId, ownedAccountId) : undefined,
        sql`${jobs.payload}->>'publishedExternalId' is not null`,
      ),
    )
    .orderBy(desc(jobs.updatedAt))
    .limit(200);

  let postsWithStats = 0;
  let totalViews = 0;
  let totalLikes = 0;
  let totalComments = 0;
  const recent: Array<{
    jobId: string;
    platform: string;
    handle: string;
    title: string;
    viewCount?: number;
    likeCount?: number;
    commentCount?: number;
    fetchedAt?: string;
  }> = [];

  for (const row of rows) {
    const perf = row.payload.ownedPerformance;
    if (!perf?.fetchedAt) continue;
    postsWithStats += 1;
    if (typeof perf.viewCount === "number") totalViews += perf.viewCount;
    if (typeof perf.likeCount === "number") totalLikes += perf.likeCount;
    const comments = perf.commentCount ?? perf.replyCount;
    if (typeof comments === "number") totalComments += comments;
    if (recent.length < 12) {
      recent.push({
        jobId: row.id,
        platform: row.platform,
        handle: row.handle,
        title: row.title || "Untitled",
        viewCount: perf.viewCount,
        likeCount: perf.likeCount,
        commentCount: comments,
        fetchedAt: perf.fetchedAt,
      });
    }
  }

  return {
    postedWithExternalId: rows.length,
    postsWithStats,
    totals: {
      viewCount: totalViews,
      likeCount: totalLikes,
      commentCount: totalComments,
    },
    recent,
  };
}
