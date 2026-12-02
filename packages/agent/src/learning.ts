import { and, desc, eq, sql } from "drizzle-orm";
import {
  getDb,
  learningOutcomes,
  patternCards,
  type JobPayload,
} from "@clipsey/db";

export async function recordOutcome(input: {
  ownedAccountId: string;
  jobId?: string;
  sourceAccountId?: string | null;
  action: "approve" | "reject" | "skip_long" | "published";
  label?: string;
  durationSeconds?: number | null;
  features?: Record<string, unknown>;
}) {
  const db = getDb();
  await db.insert(learningOutcomes).values({
    ownedAccountId: input.ownedAccountId,
    jobId: input.jobId,
    sourceAccountId: input.sourceAccountId ?? null,
    action: input.action,
    label: input.label,
    durationSeconds: input.durationSeconds ?? null,
    featuresJson: input.features ?? {},
  });

  // Simple Track B update: nudge a pattern card confidence from human taste.
  const delta =
    input.action === "approve" || input.action === "published"
      ? 0.04
      : input.action === "reject" || input.action === "skip_long"
        ? -0.03
        : 0;

  if (delta !== 0) {
    const [top] = await db
      .select()
      .from(patternCards)
      .where(and(eq(patternCards.status, "active"), eq(patternCards.scope, "global")))
      .orderBy(desc(patternCards.confidence))
      .limit(1);

    if (top) {
      const next = Math.max(0.05, Math.min(0.95, top.confidence + delta));
      await db
        .update(patternCards)
        .set({
          confidence: next,
          track: "AB",
          updatedAt: new Date(),
          evidenceOwnedIds:
            input.jobId && !top.evidenceOwnedIds.includes(input.jobId)
              ? [...top.evidenceOwnedIds, input.jobId].slice(-20)
              : top.evidenceOwnedIds,
        })
        .where(eq(patternCards.id, top.id));
    }
  }
}

/** Source quality from past approvals vs rejects (Track B prior for ranking). */
export async function sourceApproveRates(ownedAccountId?: string) {
  const db = getDb();
  const base = db
    .select({
      sourceAccountId: learningOutcomes.sourceAccountId,
      action: learningOutcomes.action,
      count: sql<number>`count(*)::int`,
    })
    .from(learningOutcomes)
    .groupBy(learningOutcomes.sourceAccountId, learningOutcomes.action);

  const rows = ownedAccountId
    ? await db
        .select({
          sourceAccountId: learningOutcomes.sourceAccountId,
          action: learningOutcomes.action,
          count: sql<number>`count(*)::int`,
        })
        .from(learningOutcomes)
        .where(eq(learningOutcomes.ownedAccountId, ownedAccountId))
        .groupBy(learningOutcomes.sourceAccountId, learningOutcomes.action)
    : await base;

  const map = new Map<string, { approve: number; reject: number }>();
  for (const row of rows) {
    if (!row.sourceAccountId) continue;
    const cur = map.get(row.sourceAccountId) ?? { approve: 0, reject: 0 };
    if (row.action === "approve" || row.action === "published") cur.approve += Number(row.count);
    if (row.action === "reject") cur.reject += Number(row.count);
    map.set(row.sourceAccountId, cur);
  }

  const rates = new Map<string, number>();
  for (const [id, v] of map) {
    const total = v.approve + v.reject;
    rates.set(id, total === 0 ? 0.5 : v.approve / total);
  }
  return rates;
}

export function scoreCandidate(input: {
  durationSeconds?: number | null;
  sourceApproveRate?: number;
  title?: string;
  nicheTags?: string[];
  engagement?: {
    viewCount?: number;
    likeCount?: number;
    commentCount?: number;
  };
}): number {
  let score = 0.5;
  const dur = input.durationSeconds;
  if (typeof dur === "number") {
    if (dur > 0 && dur <= 25) score += 0.2;
    else if (dur <= 45) score += 0.12;
    else if (dur <= 60) score += 0.05;
    else if (dur <= 90) score -= 0.05;
    else score -= 0.5;
  }
  if (typeof input.sourceApproveRate === "number") {
    score += (input.sourceApproveRate - 0.5) * 0.4;
  }
  const title = (input.title ?? "").toLowerCase();
  if (/clutch|rage|fail|insane|wtf|funny/.test(title)) score += 0.05;

  const niches = (input.nicheTags ?? []).map((t) => t.toLowerCase());
  if (niches.some((t) => ["fails", "rage", "clutch", "funny"].includes(t))) score += 0.04;
  if (niches.some((t) => ["gta", "valorant", "fortnite", "warzone", "minecraft"].includes(t))) {
    score += 0.03;
  }

  const views = input.engagement?.viewCount;
  if (typeof views === "number" && views > 0) {
    // log-scale bump — viral originals rise without dominating
    score += Math.min(0.25, Math.log10(views + 1) / 20);
  }
  const likes = input.engagement?.likeCount;
  if (typeof likes === "number" && likes > 0 && typeof views === "number" && views > 0) {
    const likeRate = likes / views;
    if (likeRate >= 0.04) score += 0.06;
    else if (likeRate >= 0.02) score += 0.03;
  }

  return score;
}

export function featuresFromJob(
  payload: JobPayload,
  sourceHandle?: string,
  nicheTags?: string[],
) {
  return {
    title: payload.title,
    durationSeconds: payload.durationSeconds,
    sourceHandle,
    nicheTags: nicheTags ?? [],
    rankScore: payload.rankScore,
    engagement: payload.engagement ?? {},
  };
}
