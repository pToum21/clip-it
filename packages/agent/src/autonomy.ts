import { and, desc, eq, sql } from "drizzle-orm";
import { agentEvents, getDb, jobs, ownedAccounts } from "@clipsey/db";
import { loadTasteModel } from "./learning";

/**
 * Confidence that a published-but-not-posted approved job is safe to suggest/auto-post.
 * Taste gate + rank score + caption quality + OAuth.
 */
export function scorePostConfidence(input: {
  rankScore?: number;
  caption?: string;
  title?: string;
  captionGenerated?: boolean;
  captionEdited?: boolean;
  oauthConnected: boolean;
  tasteBaseline?: number;
  tasteSamples?: number;
}): { confidence: number; reason: string } {
  if (!input.oauthConnected) {
    return { confidence: 0, reason: "connect platform OAuth first" };
  }
  const caption = input.caption?.trim() ?? "";
  const title = input.title?.trim() ?? "";
  if (!caption) return { confidence: 0.1, reason: "missing caption" };
  if (caption.toLowerCase() === title.toLowerCase()) {
    return { confidence: 0.25, reason: "caption still looks like OG title" };
  }

  let confidence = 0.45;
  const parts: string[] = [];

  if (typeof input.rankScore === "number") {
    confidence += Math.min(0.25, Math.max(0, (input.rankScore - 0.5) * 0.4));
    parts.push(`rank ${input.rankScore.toFixed(2)}`);
  }
  if (input.captionEdited) {
    confidence += 0.12;
    parts.push("human-edited caption");
  } else if (input.captionGenerated) {
    confidence += 0.06;
    parts.push("LLM caption");
  }
  if ((input.tasteSamples ?? 0) >= 8) {
    confidence += Math.min(0.1, Math.max(0, ((input.tasteBaseline ?? 0.5) - 0.5) * 0.3));
    parts.push("taste model warm");
  }

  confidence = Math.max(0, Math.min(0.97, confidence));
  return {
    confidence,
    reason: parts.length ? parts.join(" · ") : "baseline suggest score",
  };
}

/** Mark high-confidence approved jobs with suggestPost metadata (does not post). */
export async function refreshPostSuggestions(ownedAccountId?: string) {
  const db = getDb();
  const accounts = ownedAccountId
    ? await db.select().from(ownedAccounts).where(eq(ownedAccounts.id, ownedAccountId))
    : await db.select().from(ownedAccounts);

  let updated = 0;
  for (const owned of accounts) {
    const taste = await loadTasteModel(owned.id);
    const rows = await db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.ownedAccountId, owned.id),
          eq(jobs.state, "published"),
          sql`coalesce(${jobs.payload}->>'publishedExternalId','') = ''`,
        ),
      )
      .orderBy(desc(jobs.updatedAt))
      .limit(30);

    for (const job of rows) {
      const { confidence, reason } = scorePostConfidence({
        rankScore: job.payload.rankScore,
        caption: job.payload.caption,
        title: job.payload.title,
        captionGenerated: job.payload.llm?.captionGenerated,
        captionEdited: job.payload.llm?.captionEdited,
        oauthConnected: Boolean(owned.oauthTokens?.accessToken),
        tasteBaseline: taste.baseline,
        tasteSamples: taste.sampleSize,
      });

      const min = owned.autopilotMinConfidence ?? 0.75;
      if (confidence < min) {
        if (job.payload.suggestPost) {
          const rest = { ...job.payload };
          delete rest.suggestPost;
          await db
            .update(jobs)
            .set({ payload: rest, updatedAt: new Date() })
            .where(eq(jobs.id, job.id));
        }
        continue;
      }

      await db
        .update(jobs)
        .set({
          payload: {
            ...job.payload,
            suggestPost: {
              confidence,
              reason,
              at: new Date().toISOString(),
            },
          },
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));
      updated += 1;
    }
  }

  if (updated > 0) {
    await db.insert(agentEvents).values({
      ownedAccountId: ownedAccountId ?? accounts[0]?.id ?? null,
      kind: "autopilot",
      message: `post suggestions refreshed=${updated}`,
    });
  }
  return { updated };
}
