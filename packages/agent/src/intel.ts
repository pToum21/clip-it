import { desc, eq, inArray, sql } from "drizzle-orm";
import {
  getDb,
  jobs,
  learningOutcomes,
  ownedAccounts,
  sourceAccounts,
} from "@clipsey/db";
import { computePostedPerformance } from "./post-metrics";
import { performanceInsightsFromJobs } from "./performance-learning";

export type TrainingIntel = {
  decisions: {
    approve: number;
    reject: number;
    skipLong: number;
    published: number;
    totalTaste: number;
    approveRate: number | null;
  };
  sources: Array<{
    sourceAccountId: string;
    handle: string;
    platform: string;
    approve: number;
    reject: number;
    total: number;
    approveRate: number;
  }>;
  niches: Array<{
    tag: string;
    approve: number;
    reject: number;
    total: number;
    approveRate: number;
  }>;
  durations: Array<{
    bucket: string;
    approve: number;
    reject: number;
    total: number;
    approveRate: number;
  }>;
  insights: Array<{
    kind: "source" | "niche" | "duration" | "summary" | "posted" | "brand" | "perf";
    headline: string;
    detail: string;
    confidence: number;
  }>;
  queue: {
    awaitingApproval: number;
  };
  posted: Awaited<ReturnType<typeof computePostedPerformance>>;
  brandBriefs: Array<{
    handle: string;
    platform: string;
    brief: NonNullable<import("@clipsey/shared").IdentityPack["brandBrief"]> | null;
  }>;
  sourceScorecards: Array<{
    handle: string;
    platform: string;
    scorecard: import("@clipsey/db").SourceScorecard | null;
  }>;
  performanceLeaders: {
    topSources: Array<{ handle: string; avgViews: number; posts: number }>;
    topNiches: Array<{ tag: string; avgViews: number; posts: number }>;
  };
};

function rate(approve: number, reject: number) {
  const total = approve + reject;
  return total === 0 ? 0 : approve / total;
}

function durationBucket(seconds?: number | null) {
  if (seconds == null || !Number.isFinite(seconds)) return "unknown";
  if (seconds <= 25) return "0–25s";
  if (seconds <= 45) return "26–45s";
  if (seconds <= 60) return "46–60s";
  if (seconds <= 90) return "61–90s";
  return "90s+";
}

/** Aggregate approve/reject taste into operator-useful intel (no LLM). */
export async function computeTrainingIntel(ownedAccountId?: string): Promise<TrainingIntel> {
  const db = getDb();

  const outcomeRows = ownedAccountId
    ? await db
        .select()
        .from(learningOutcomes)
        .where(eq(learningOutcomes.ownedAccountId, ownedAccountId))
        .orderBy(desc(learningOutcomes.createdAt))
        .limit(2000)
    : await db.select().from(learningOutcomes).orderBy(desc(learningOutcomes.createdAt)).limit(2000);

  const decisions = {
    approve: 0,
    reject: 0,
    skipLong: 0,
    published: 0,
    totalTaste: 0,
    approveRate: null as number | null,
  };

  const sourceMap = new Map<string, { approve: number; reject: number }>();
  const nicheMap = new Map<string, { approve: number; reject: number }>();
  const durationMap = new Map<string, { approve: number; reject: number }>();

  for (const row of outcomeRows) {
    if (row.action === "approve") decisions.approve += 1;
    if (row.action === "published") decisions.published += 1;
    if (row.action === "reject") decisions.reject += 1;
    if (row.action === "skip_long") decisions.skipLong += 1;

    const isApprove = row.action === "approve" || row.action === "published";
    const isReject = row.action === "reject";
    if (!isApprove && !isReject) continue;

    if (row.sourceAccountId) {
      const cur = sourceMap.get(row.sourceAccountId) ?? { approve: 0, reject: 0 };
      if (isApprove) cur.approve += 1;
      else cur.reject += 1;
      sourceMap.set(row.sourceAccountId, cur);
    }

    const features = (row.featuresJson ?? {}) as {
      nicheTags?: unknown;
      engagement?: { viewCount?: number };
    };
    const niches = Array.isArray(features.nicheTags)
      ? features.nicheTags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];
    for (const tag of niches) {
      const key = tag.toLowerCase();
      const cur = nicheMap.get(key) ?? { approve: 0, reject: 0 };
      if (isApprove) cur.approve += 1;
      else cur.reject += 1;
      nicheMap.set(key, cur);
    }

    const bucket = durationBucket(row.durationSeconds);
    const dcur = durationMap.get(bucket) ?? { approve: 0, reject: 0 };
    if (isApprove) dcur.approve += 1;
    else dcur.reject += 1;
    durationMap.set(bucket, dcur);
  }

  decisions.totalTaste = decisions.approve + decisions.published + decisions.reject;
  decisions.approveRate =
    decisions.totalTaste === 0
      ? null
      : (decisions.approve + decisions.published) / decisions.totalTaste;

  const sourceIds = [...sourceMap.keys()];
  const sourceRows =
    sourceIds.length === 0
      ? []
      : await db.select().from(sourceAccounts).where(inArray(sourceAccounts.id, sourceIds));

  const handleById = new Map(sourceRows.map((s) => [s.id, s]));

  const sources = [...sourceMap.entries()]
    .map(([sourceAccountId, v]) => {
      const src = handleById.get(sourceAccountId);
      const total = v.approve + v.reject;
      return {
        sourceAccountId,
        handle: src?.handle ?? "unknown",
        platform: src?.platform ?? "unknown",
        approve: v.approve,
        reject: v.reject,
        total,
        approveRate: rate(v.approve, v.reject),
      };
    })
    .filter((s) => s.total >= 1)
    .sort((a, b) => b.total - a.total || b.approveRate - a.approveRate);

  const niches = [...nicheMap.entries()]
    .map(([tag, v]) => {
      const total = v.approve + v.reject;
      return {
        tag,
        approve: v.approve,
        reject: v.reject,
        total,
        approveRate: rate(v.approve, v.reject),
      };
    })
    .filter((n) => n.total >= 1)
    .sort((a, b) => b.total - a.total || b.approveRate - a.approveRate);

  const durations = [...durationMap.entries()]
    .map(([bucket, v]) => {
      const total = v.approve + v.reject;
      return {
        bucket,
        approve: v.approve,
        reject: v.reject,
        total,
        approveRate: rate(v.approve, v.reject),
      };
    })
    .filter((d) => d.bucket !== "unknown" && d.total >= 1)
    .sort((a, b) => b.total - a.total);

  const insights: TrainingIntel["insights"] = [];

  if (decisions.totalTaste > 0) {
    insights.push({
      kind: "summary",
      headline: `Taste sample: ${decisions.approve + decisions.published} approved · ${decisions.reject} rejected`,
      detail: `Approve rate ${(decisions.approveRate! * 100).toFixed(0)}% across ${decisions.totalTaste} decisions (skip_long=${decisions.skipLong}).`,
      confidence: Math.min(0.9, 0.25 + decisions.totalTaste / 80),
    });
  }

  const strongSources = sources.filter((s) => s.total >= 2 && s.approveRate >= 0.7);
  for (const s of strongSources.slice(0, 3)) {
    insights.push({
      kind: "source",
      headline: `${s.handle} is pulling your taste (${(s.approveRate * 100).toFixed(0)}% approve)`,
      detail: `${s.approve} approved · ${s.reject} rejected on ${s.platform}. Prefer this source in ranking.`,
      confidence: Math.min(0.85, 0.35 + s.total / 20),
    });
  }

  const weakSources = sources.filter((s) => s.total >= 2 && s.approveRate <= 0.35);
  for (const s of weakSources.slice(0, 3)) {
    insights.push({
      kind: "source",
      headline: `${s.handle} underperforms for you (${(s.approveRate * 100).toFixed(0)}% approve)`,
      detail: `${s.approve} approved · ${s.reject} rejected. Consider removing from watchlist.`,
      confidence: Math.min(0.85, 0.35 + s.total / 20),
    });
  }

  const strongNiches = niches.filter((n) => n.total >= 2 && n.approveRate >= 0.65);
  for (const n of strongNiches.slice(0, 3)) {
    insights.push({
      kind: "niche",
      headline: `Niche “${n.tag}” fits your approvals`,
      detail: `${n.approve}/${n.total} approved. Lean into this niche when ranking.`,
      confidence: Math.min(0.8, 0.3 + n.total / 25),
    });
  }

  const bestDuration = [...durations].sort((a, b) => b.approveRate - a.approveRate)[0];
  if (bestDuration && bestDuration.total >= 3) {
    insights.push({
      kind: "duration",
      headline: `${bestDuration.bucket} clips win most often`,
      detail: `${(bestDuration.approveRate * 100).toFixed(0)}% approve rate across ${bestDuration.total} decisions.`,
      confidence: Math.min(0.8, 0.3 + bestDuration.total / 30),
    });
  }

  const [awaiting] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(jobs)
    .where(eq(jobs.state, "awaiting_approval"));

  const posted = await computePostedPerformance(ownedAccountId);

  if (posted.postsWithStats > 0) {
    insights.unshift({
      kind: "posted",
      headline: `Owned posts: ${posted.totals.viewCount.toLocaleString()} views · ${posted.totals.likeCount.toLocaleString()} likes`,
      detail: `${posted.postsWithStats}/${posted.postedWithExternalId} live posts have pulled X/YouTube stats into Clipsey.`,
      confidence: Math.min(0.9, 0.3 + posted.postsWithStats / 20),
    });
  } else if (posted.postedWithExternalId > 0) {
    insights.unshift({
      kind: "posted",
      headline: `${posted.postedWithExternalId} posts live — stats not synced yet`,
      detail: "Hit /REFRESH METRICS on /METRICS (or wait for the worker sync) to pull X/YouTube performance back in.",
      confidence: 0.4,
    });
  }

  const ownedRows = ownedAccountId
    ? await db.select().from(ownedAccounts).where(eq(ownedAccounts.id, ownedAccountId))
    : await db.select().from(ownedAccounts);
  const brandBriefs = ownedRows.map((o) => ({
    handle: o.handle,
    platform: o.platform,
    brief: o.identityPack.brandBrief ?? null,
  }));
  for (const b of brandBriefs) {
    if (b.brief?.summary) {
      insights.unshift({
        kind: "brand",
        headline: `${b.handle} brand brain`,
        detail: b.brief.summary,
        confidence: 0.55,
      });
    }
  }

  const allSources = await db.select().from(sourceAccounts).limit(40);
  const sourceScorecards = allSources.map((s) => ({
    handle: s.handle,
    platform: s.platform,
    scorecard: s.researchJson?.scorecard ?? null,
  }));

  const perfJobs = await db
    .select({
      payload: jobs.payload,
      sourceAccountId: jobs.sourceAccountId,
    })
    .from(jobs)
    .where(ownedAccountId ? eq(jobs.ownedAccountId, ownedAccountId) : undefined)
    .orderBy(desc(jobs.updatedAt))
    .limit(80);
  const sourceMeta = new Map(allSources.map((s) => [s.id, s]));
  const performanceLeaders = performanceInsightsFromJobs(
    perfJobs.map((row) => ({
      payload: row.payload,
      sourceHandle: row.sourceAccountId
        ? sourceMeta.get(row.sourceAccountId)?.handle
        : undefined,
      nicheTags: row.sourceAccountId
        ? sourceMeta.get(row.sourceAccountId)?.nicheTags
        : undefined,
    })),
  );
  if (performanceLeaders.topSources[0]) {
    const top = performanceLeaders.topSources[0];
    insights.unshift({
      kind: "perf",
      headline: `${top.handle} leads owned views (~${Math.round(top.avgViews).toLocaleString()} avg)`,
      detail: `Across ${top.posts} posted clips with stats — lean into this source when ranking.`,
      confidence: Math.min(0.85, 0.35 + top.posts / 15),
    });
  }

  return {
    decisions,
    sources,
    niches,
    durations,
    insights,
    queue: { awaitingApproval: Number(awaiting?.count ?? 0) },
    posted,
    brandBriefs,
    sourceScorecards,
    performanceLeaders,
  };
}
