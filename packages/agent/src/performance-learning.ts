import { and, desc, eq, sql } from "drizzle-orm";
import {
  agentEvents,
  getDb,
  jobs,
  ownedAccounts,
  patternCards,
  type JobPayload,
} from "@clipsey/db";
import { outcomeLabelFromPerformance, upsertDecisionCase } from "./decision-cases";
import { syncOwnedPostMetrics } from "./post-metrics";

/**
 * After metrics sync, label winners/meh/dud and nudge patterns from owned performance.
 */
export async function applyOwnedPerformanceLearning(ownedAccountId?: string) {
  const db = getDb();
  const rows = await db
    .select({
      job: jobs,
      platform: ownedAccounts.platform,
      handle: ownedAccounts.handle,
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
    .limit(80);

  let labeled = 0;
  let winners = 0;

  for (const { job, platform } of rows) {
    const label = outcomeLabelFromPerformance(job.payload.ownedPerformance, platform);
    if (!label) continue;

    const prev = job.payload.outcomeLabel;
    if (prev !== label) {
      await db
        .update(jobs)
        .set({
          payload: { ...job.payload, outcomeLabel: label },
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));
      labeled += 1;
    }
    if (label === "winner") winners += 1;

    await upsertDecisionCase({
      jobId: job.id,
      ownedAccountId: job.ownedAccountId,
      sourceAccountId: job.sourceAccountId,
      patch: {
        outcomeLabel: label,
        ownedViews: job.payload.ownedPerformance?.viewCount,
        ownedLikes: job.payload.ownedPerformance?.likeCount,
        publishedExternalId: job.payload.publishedExternalId,
        publishedAt: job.payload.publishedAt,
        platform,
      },
    });

    // Performance-backed pattern nudge
    const [top] = await db
      .select()
      .from(patternCards)
      .where(and(eq(patternCards.status, "active"), eq(patternCards.scope, "global")))
      .orderBy(desc(patternCards.confidence))
      .limit(1);
    if (top) {
      const delta = label === "winner" ? 0.03 : label === "dud" ? -0.025 : 0;
      if (delta !== 0) {
        await db
          .update(patternCards)
          .set({
            confidence: Math.max(0.05, Math.min(0.95, top.confidence + delta)),
            track: "AB",
            evidenceOwnedIds: !top.evidenceOwnedIds.includes(job.id)
              ? [...top.evidenceOwnedIds, job.id].slice(-20)
              : top.evidenceOwnedIds,
            updatedAt: new Date(),
          })
          .where(eq(patternCards.id, top.id));
      }
    }
  }

  if (labeled > 0) {
    await db.insert(agentEvents).values({
      ownedAccountId: ownedAccountId ?? rows[0]?.job.ownedAccountId ?? null,
      kind: "learning",
      message: `performance labels updated=${labeled} winners=${winners}`,
    });
  }

  return { labeled, winners, checked: rows.length };
}

/** Captions from winner / edited posts for few-shot style. */
export async function winnerStyleCaptions(ownedAccountId: string, limit = 5) {
  const db = getDb();
  const rows = await db
    .select({ payload: jobs.payload })
    .from(jobs)
    .where(eq(jobs.ownedAccountId, ownedAccountId))
    .orderBy(desc(jobs.updatedAt))
    .limit(60);

  const out: string[] = [];
  const avoid: string[] = [];
  for (const row of rows) {
    const caption = row.payload.caption?.trim();
    const title = row.payload.title?.trim() ?? "";
    if (!caption || caption.toLowerCase() === title.toLowerCase()) continue;

    if (row.payload.outcomeLabel === "winner" || row.payload.llm?.captionEdited) {
      out.push(caption);
    }
    if (
      /energy|vibe|only true/i.test(caption) ||
      row.payload.outcomeLabel === "dud"
    ) {
      avoid.push(caption);
    }
    if (out.length >= limit) break;
  }
  return { styleExamples: out, avoidExamples: avoid.slice(0, 3) };
}

/**
 * Scheduled brain tick: refresh owned metrics, label outcomes, keep history dense.
 * Safe to call from worker poll /metrics path.
 */
export async function runPerformanceBrainTick(input?: {
  ownedAccountId?: string;
  force?: boolean;
}) {
  const sync = await syncOwnedPostMetrics({
    ownedAccountId: input?.ownedAccountId,
    force: Boolean(input?.force),
    limit: 40,
    staleMinutes: input?.force ? 0 : Number(process.env.METRICS_STALE_MINUTES ?? 30),
  });
  const learning = await applyOwnedPerformanceLearning(input?.ownedAccountId);
  return { sync, learning };
}

export function performanceInsightsFromJobs(
  rows: Array<{ payload: JobPayload; sourceHandle?: string; nicheTags?: string[] }>,
) {
  const bySource = new Map<string, { views: number; n: number }>();
  const byNiche = new Map<string, { views: number; n: number }>();

  for (const row of rows) {
    const views = row.payload.ownedPerformance?.viewCount;
    if (typeof views !== "number") continue;
    const src = row.sourceHandle ?? "unknown";
    const s = bySource.get(src) ?? { views: 0, n: 0 };
    s.views += views;
    s.n += 1;
    bySource.set(src, s);
    for (const tag of row.nicheTags ?? []) {
      const key = tag.toLowerCase();
      const n = byNiche.get(key) ?? { views: 0, n: 0 };
      n.views += views;
      n.n += 1;
      byNiche.set(key, n);
    }
  }

  const topSources = [...bySource.entries()]
    .map(([handle, v]) => ({
      handle,
      avgViews: v.n ? v.views / v.n : 0,
      posts: v.n,
    }))
    .sort((a, b) => b.avgViews - a.avgViews)
    .slice(0, 5);

  const topNiches = [...byNiche.entries()]
    .map(([tag, v]) => ({
      tag,
      avgViews: v.n ? v.views / v.n : 0,
      posts: v.n,
    }))
    .sort((a, b) => b.avgViews - a.avgViews)
    .slice(0, 5);

  return { topSources, topNiches };
}
