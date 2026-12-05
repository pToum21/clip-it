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
    : await db
        .select({
          sourceAccountId: learningOutcomes.sourceAccountId,
          action: learningOutcomes.action,
          count: sql<number>`count(*)::int`,
        })
        .from(learningOutcomes)
        .groupBy(learningOutcomes.sourceAccountId, learningOutcomes.action);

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

export type ActivePattern = {
  id: string;
  hypothesis: string;
  confidence: number;
  keywords: string[];
};

export type TasteModel = {
  sampleSize: number;
  baseline: number;
  durationBoost: Record<string, number>;
  nicheBoost: Record<string, number>;
  titleCueBoost: Record<string, number>;
  patterns: ActivePattern[];
};

const TITLE_CUES = [
  "clutch",
  "rage",
  "fail",
  "insane",
  "wtf",
  "funny",
  "crash",
  "win",
  "lose",
  "speedrun",
] as const;

function durationBucket(seconds: number | null | undefined) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "unknown";
  if (seconds <= 25) return "0-25";
  if (seconds <= 45) return "26-45";
  if (seconds <= 60) return "46-60";
  if (seconds <= 90) return "61-90";
  return "90+";
}

function keywordsFromHypothesis(hypothesis: string) {
  return hypothesis
    .toLowerCase()
    .replace(/[^a-z0-9\s≤≥<>]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4)
    .filter(
      (w) =>
        ![
          "with",
          "that",
          "this",
          "from",
          "should",
          "clips",
          "more",
          "than",
          "have",
          "when",
          "into",
        ].includes(w),
    )
    .slice(0, 8);
}

function rateDelta(approve: number, reject: number) {
  const total = approve + reject;
  if (total < 2) return 0;
  return approve / total - 0.5;
}

/** Fit lightweight feature weights from stored taste + load active pattern cards. */
export async function loadTasteModel(ownedAccountId?: string): Promise<TasteModel> {
  const db = getDb();

  const outcomes = ownedAccountId
    ? await db
        .select({
          action: learningOutcomes.action,
          durationSeconds: learningOutcomes.durationSeconds,
          featuresJson: learningOutcomes.featuresJson,
          label: learningOutcomes.label,
        })
        .from(learningOutcomes)
        .where(eq(learningOutcomes.ownedAccountId, ownedAccountId))
        .orderBy(desc(learningOutcomes.createdAt))
        .limit(400)
    : await db
        .select({
          action: learningOutcomes.action,
          durationSeconds: learningOutcomes.durationSeconds,
          featuresJson: learningOutcomes.featuresJson,
          label: learningOutcomes.label,
        })
        .from(learningOutcomes)
        .orderBy(desc(learningOutcomes.createdAt))
        .limit(400);

  const taste = outcomes.filter(
    (o) => o.action === "approve" || o.action === "reject" || o.action === "published",
  );

  let approve = 0;
  let reject = 0;
  const dur = new Map<string, { a: number; r: number }>();
  const niche = new Map<string, { a: number; r: number }>();
  const cues = new Map<string, { a: number; r: number }>();

  for (const row of taste) {
    const isUp = row.action === "approve" || row.action === "published";
    if (isUp) approve += 1;
    else reject += 1;

    const bucket = durationBucket(row.durationSeconds);
    const d = dur.get(bucket) ?? { a: 0, r: 0 };
    if (isUp) d.a += 1;
    else d.r += 1;
    dur.set(bucket, d);

    const features = (row.featuresJson ?? {}) as Record<string, unknown>;
    const tags = Array.isArray(features.nicheTags)
      ? features.nicheTags.filter((t): t is string => typeof t === "string")
      : [];
    for (const tag of tags) {
      const key = tag.toLowerCase();
      const n = niche.get(key) ?? { a: 0, r: 0 };
      if (isUp) n.a += 1;
      else n.r += 1;
      niche.set(key, n);
    }

    const title = `${row.label ?? ""} ${typeof features.title === "string" ? features.title : ""}`.toLowerCase();
    for (const cue of TITLE_CUES) {
      if (!title.includes(cue)) continue;
      const c = cues.get(cue) ?? { a: 0, r: 0 };
      if (isUp) c.a += 1;
      else c.r += 1;
      cues.set(cue, c);
    }
  }

  const patternRows = await db
    .select()
    .from(patternCards)
    .where(eq(patternCards.status, "active"))
    .orderBy(desc(patternCards.confidence))
    .limit(12);

  const durationBoost: Record<string, number> = {};
  for (const [k, v] of dur) durationBoost[k] = rateDelta(v.a, v.r);

  const nicheBoost: Record<string, number> = {};
  for (const [k, v] of niche) nicheBoost[k] = rateDelta(v.a, v.r);

  const titleCueBoost: Record<string, number> = {};
  for (const [k, v] of cues) titleCueBoost[k] = rateDelta(v.a, v.r);

  const total = approve + reject;
  return {
    sampleSize: total,
    baseline: total === 0 ? 0.5 : approve / total,
    durationBoost,
    nicheBoost,
    titleCueBoost,
    patterns: patternRows.map((p) => ({
      id: p.id,
      hypothesis: p.hypothesis,
      confidence: p.confidence,
      keywords: keywordsFromHypothesis(p.hypothesis),
    })),
  };
}

export function scoreCandidate(input: {
  durationSeconds?: number | null;
  sourceApproveRate?: number;
  /** Candidate views / source median views */
  relativeHeat?: number;
  title?: string;
  nicheTags?: string[];
  engagement?: {
    viewCount?: number;
    likeCount?: number;
    commentCount?: number;
  };
  taste?: TasteModel;
}): { score: number; patternHits: string[] } {
  let score = 0.5;
  const dur = input.durationSeconds;
  const bucket = durationBucket(dur);
  const patternHits: string[] = [];

  // Prior heuristic duration curve
  if (typeof dur === "number") {
    if (dur > 0 && dur <= 25) score += 0.2;
    else if (dur <= 45) score += 0.12;
    else if (dur <= 60) score += 0.05;
    else if (dur <= 90) score -= 0.05;
    else score -= 0.5;
  }

  // Learned duration preference overrides/extends prior
  if (input.taste?.durationBoost[bucket] != null) {
    score += input.taste.durationBoost[bucket] * 0.55;
  }

  if (typeof input.sourceApproveRate === "number") {
    score += (input.sourceApproveRate - 0.5) * 0.4;
  }

  // Relative heat vs channel baseline (source intelligence)
  if (typeof input.relativeHeat === "number" && Number.isFinite(input.relativeHeat)) {
    if (input.relativeHeat >= 3) score += 0.18;
    else if (input.relativeHeat >= 2) score += 0.12;
    else if (input.relativeHeat >= 1.3) score += 0.06;
    else if (input.relativeHeat < 0.5) score -= 0.08;
  }

  const title = (input.title ?? "").toLowerCase();
  for (const cue of TITLE_CUES) {
    if (!title.includes(cue)) continue;
    score += 0.04;
    if (input.taste?.titleCueBoost[cue] != null) {
      score += input.taste.titleCueBoost[cue] * 0.5;
    }
  }

  const niches = (input.nicheTags ?? []).map((t) => t.toLowerCase());
  if (niches.some((t) => ["fails", "rage", "clutch", "funny"].includes(t))) score += 0.04;
  if (niches.some((t) => ["gta", "valorant", "fortnite", "warzone", "minecraft"].includes(t))) {
    score += 0.03;
  }
  for (const tag of niches) {
    const boost = input.taste?.nicheBoost[tag];
    if (boost != null) score += boost * 0.45;
  }

  // Pattern cards: boost when title/niches echo an active hypothesis
  for (const pattern of input.taste?.patterns ?? []) {
    if (!pattern.keywords.length) continue;
    const hay = `${title} ${niches.join(" ")}`;
    const hits = pattern.keywords.filter((k) => hay.includes(k)).length;
    if (hits === 0) continue;
    score += Math.min(0.12, pattern.confidence * 0.15 * hits);
    patternHits.push(pattern.hypothesis);
  }

  // Mild pull toward overall approve baseline once we have enough taste samples
  if (input.taste && input.taste.sampleSize >= 8) {
    score += (input.taste.baseline - 0.5) * 0.15;
  }

  const views = input.engagement?.viewCount;
  if (typeof views === "number" && views > 0) {
    score += Math.min(0.25, Math.log10(views + 1) / 20);
  }
  const likes = input.engagement?.likeCount;
  if (typeof likes === "number" && likes > 0 && typeof views === "number" && views > 0) {
    const likeRate = likes / views;
    if (likeRate >= 0.04) score += 0.06;
    else if (likeRate >= 0.02) score += 0.03;
  }

  return { score, patternHits: patternHits.slice(0, 2) };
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
    hook: payload.hook,
    llmModel: payload.llm?.model,
  };
}
