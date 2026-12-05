import { eq } from "drizzle-orm";
import {
  decisionCases,
  getDb,
  type DecisionCaseRow,
  type JobPayload,
} from "@clipsey/db";

/** Upsert the knowledge-base case for a job (merge patch into caseJson). */
export async function upsertDecisionCase(input: {
  jobId: string;
  ownedAccountId: string;
  sourceAccountId?: string | null;
  patch: DecisionCaseRow;
}) {
  const db = getDb();
  const [existing] = await db
    .select()
    .from(decisionCases)
    .where(eq(decisionCases.jobId, input.jobId))
    .limit(1);

  if (!existing) {
    await db.insert(decisionCases).values({
      jobId: input.jobId,
      ownedAccountId: input.ownedAccountId,
      sourceAccountId: input.sourceAccountId ?? null,
      caseJson: input.patch,
      updatedAt: new Date(),
    });
    return;
  }

  await db
    .update(decisionCases)
    .set({
      sourceAccountId: input.sourceAccountId ?? existing.sourceAccountId,
      caseJson: { ...existing.caseJson, ...input.patch },
      updatedAt: new Date(),
    })
    .where(eq(decisionCases.id, existing.id));
}

export function outcomeLabelFromPerformance(
  perf: JobPayload["ownedPerformance"] | undefined,
  platform?: string,
): "winner" | "meh" | "dud" | undefined {
  if (!perf?.fetchedAt) return undefined;
  const views = perf.viewCount ?? perf.impressionCount ?? 0;
  const likes = perf.likeCount ?? 0;
  // Tunable thresholds — X impressions run higher than YT Shorts early views.
  const winViews = platform === "x" ? 2500 : 1500;
  const mehViews = platform === "x" ? 400 : 200;
  if (views >= winViews || likes >= 80) return "winner";
  if (views >= mehViews || likes >= 15) return "meh";
  return "dud";
}

export async function listDecisionCases(ownedAccountId?: string, limit = 100) {
  const db = getDb();
  const rows = ownedAccountId
    ? await db
        .select()
        .from(decisionCases)
        .where(eq(decisionCases.ownedAccountId, ownedAccountId))
        .limit(limit)
    : await db.select().from(decisionCases).limit(limit);
  return rows;
}
