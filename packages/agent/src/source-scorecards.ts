import { desc, eq } from "drizzle-orm";
import {
  getDb,
  sourceAccounts,
  sourcePosts,
  type SourceScorecard,
} from "@clipsey/db";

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
  "gta",
  "stream",
] as const;

function durationBucket(seconds: number | null | undefined) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "unknown";
  if (seconds <= 25) return "0-25";
  if (seconds <= 45) return "26-45";
  if (seconds <= 60) return "46-60";
  if (seconds <= 90) return "61-90";
  return "90+";
}

function median(nums: number[]) {
  if (!nums.length) return undefined;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid];
}

/** Rebuild rolling scorecard for a source from discovered posts. */
export async function refreshSourceScorecard(sourceAccountId: string): Promise<SourceScorecard> {
  const db = getDb();
  const posts = await db
    .select()
    .from(sourcePosts)
    .where(eq(sourcePosts.sourceAccountId, sourceAccountId))
    .orderBy(desc(sourcePosts.discoveredAt))
    .limit(80);

  const views: number[] = [];
  const likes: number[] = [];
  const durBuckets = new Map<string, number>();
  const cueCounts = new Map<string, number>();
  let oldest: number | null = null;
  let newest: number | null = null;

  for (const post of posts) {
    const stats = (post.statsJson ?? {}) as {
      viewCount?: number;
      likeCount?: number;
    };
    if (typeof stats.viewCount === "number" && stats.viewCount > 0) views.push(stats.viewCount);
    if (typeof stats.likeCount === "number" && stats.likeCount >= 0) likes.push(stats.likeCount);

    const bucket = durationBucket(post.durationSeconds);
    if (bucket !== "unknown") {
      durBuckets.set(bucket, (durBuckets.get(bucket) ?? 0) + 1);
    }

    const title = `${post.title ?? ""} ${post.caption ?? ""}`.toLowerCase();
    for (const cue of TITLE_CUES) {
      if (title.includes(cue)) cueCounts.set(cue, (cueCounts.get(cue) ?? 0) + 1);
    }

    const t = post.postedAt?.getTime() ?? post.discoveredAt.getTime();
    if (oldest == null || t < oldest) oldest = t;
    if (newest == null || t > newest) newest = t;
  }

  let bestDurationBucket: string | undefined;
  let bestCount = 0;
  for (const [bucket, count] of durBuckets) {
    if (count > bestCount) {
      bestCount = count;
      bestDurationBucket = bucket;
    }
  }

  const topTitleCues = [...cueCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([cue]) => cue);

  const medViews = median(views);
  const medLikes = median(likes);
  const likeRate =
    medViews && medViews > 0 && medLikes != null ? medLikes / medViews : undefined;

  let postFrequencyPerWeek: number | undefined;
  if (oldest != null && newest != null && posts.length >= 2) {
    const weeks = Math.max(1 / 7, (newest - oldest) / (7 * 24 * 60 * 60 * 1000));
    postFrequencyPerWeek = posts.length / weeks;
  }

  const scorecard: SourceScorecard = {
    sampleSize: posts.length,
    medianViews: medViews,
    medianLikes: medLikes,
    likeRate,
    bestDurationBucket,
    topTitleCues,
    postFrequencyPerWeek,
    updatedAt: new Date().toISOString(),
  };

  const [source] = await db
    .select()
    .from(sourceAccounts)
    .where(eq(sourceAccounts.id, sourceAccountId))
    .limit(1);
  if (source) {
    await db
      .update(sourceAccounts)
      .set({
        researchJson: { ...(source.researchJson ?? {}), scorecard },
        updatedAt: new Date(),
      })
      .where(eq(sourceAccounts.id, sourceAccountId));
  }

  return scorecard;
}

/** Candidate views / source median — >1 means hotter than typical for that channel. */
export function relativeHeat(
  viewCount: number | undefined,
  scorecard: SourceScorecard | undefined,
): number | undefined {
  if (typeof viewCount !== "number" || viewCount <= 0) return undefined;
  const medianViews = scorecard?.medianViews;
  if (!medianViews || medianViews <= 0) return undefined;
  return viewCount / medianViews;
}

export function explainRankFactors(input: {
  durationSeconds?: number | null;
  sourceApproveRate?: number;
  relativeHeat?: number;
  title?: string;
  patternHits?: string[];
}): string {
  const parts: string[] = [];
  if (typeof input.relativeHeat === "number") {
    if (input.relativeHeat >= 2.5) parts.push(`source outlier (${input.relativeHeat.toFixed(1)}× channel median)`);
    else if (input.relativeHeat >= 1.3) parts.push("above-average heat for this source");
  }
  if (typeof input.sourceApproveRate === "number") {
    if (input.sourceApproveRate >= 0.7) parts.push("source fits your taste");
    else if (input.sourceApproveRate <= 0.35) parts.push("source often rejected");
  }
  const dur = input.durationSeconds;
  if (typeof dur === "number") {
    if (dur > 0 && dur <= 45) parts.push(`${Math.round(dur)}s length band`);
    else if (dur > 60) parts.push("longer clip (weaker prior)");
  }
  if (input.patternHits?.length) {
    parts.push(`pattern: ${input.patternHits[0]}`);
  }
  if (!parts.length) return "default ranking heuristics";
  return parts.slice(0, 3).join(" · ");
}
