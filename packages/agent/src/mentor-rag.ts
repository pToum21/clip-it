import { and, cosineDistance, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  getDb,
  mentorBriefs,
  mentorEvents,
  sourceAccounts,
  type MentorBriefJson,
  type MentorEventKind,
} from "@clipsey/db";
import OpenAI from "openai";
import { llmConfigured } from "./llm";

const EMBED_MODEL = "text-embedding-3-small";
const EMBED_DIMS = 1536;

function openaiClient() {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  return new OpenAI({ apiKey: key });
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  const openai = openaiClient();
  if (!openai || !llmConfigured()) {
    throw new Error("OPENAI_API_KEY required for embeddings");
  }
  const cleaned = texts.map((t) => t.trim().slice(0, 8000)).filter(Boolean);
  if (!cleaned.length) return [];

  const res = await openai.embeddings.create({
    model: EMBED_MODEL,
    input: cleaned,
  });
  return res.data
    .sort((a, b) => a.index - b.index)
    .map((row) => {
      const v = row.embedding;
      if (v.length !== EMBED_DIMS) {
        throw new Error(`unexpected embedding dims ${v.length}`);
      }
      return v;
    });
}

function eventEmbedText(row: {
  kind: string;
  text: string | null;
  contextJson: { whyTag?: string; parentText?: string } | null;
}) {
  return [row.kind, row.contextJson?.whyTag, row.text?.trim(), row.contextJson?.parentText?.trim()]
    .filter(Boolean)
    .join("\n")
    .trim();
}

export async function embedMentorEvent(eventId: string): Promise<boolean> {
  const db = getDb();
  const [row] = await db
    .select({
      id: mentorEvents.id,
      text: mentorEvents.text,
      kind: mentorEvents.kind,
      contextJson: mentorEvents.contextJson,
    })
    .from(mentorEvents)
    .where(eq(mentorEvents.id, eventId))
    .limit(1);
  if (!row) return false;

  const bits = eventEmbedText(row);
  if (!bits) return false;

  try {
    const [embedding] = await embedTexts([bits]);
    if (!embedding) return false;
    await db
      .update(mentorEvents)
      .set({ embedding })
      .where(eq(mentorEvents.id, eventId));
    return true;
  } catch (err) {
    console.warn(
      "[mentor-rag] embed failed",
      eventId,
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

/** Backfill missing embeddings in OpenAI batches (newest first). */
export async function backfillMentorEmbeddings(opts?: {
  ownedAccountId?: string;
  limit?: number;
}) {
  const db = getDb();
  const limit = Math.min(200, Math.max(1, opts?.limit ?? 80));
  const batchSize = 32;
  const rows = await db
    .select({
      id: mentorEvents.id,
      text: mentorEvents.text,
      kind: mentorEvents.kind,
      contextJson: mentorEvents.contextJson,
    })
    .from(mentorEvents)
    .where(
      and(
        isNull(mentorEvents.embedding),
        opts?.ownedAccountId
          ? eq(mentorEvents.ownedAccountId, opts.ownedAccountId)
          : undefined,
      ),
    )
    .orderBy(desc(mentorEvents.ingestedAt))
    .limit(limit);

  let embedded = 0;
  let failed = 0;
  let skippedEmpty = 0;

  for (let i = 0; i < rows.length; i += batchSize) {
    const chunk = rows.slice(i, i + batchSize);
    const ready: Array<{ id: string; text: string }> = [];
    for (const row of chunk) {
      const text = eventEmbedText(row);
      if (!text) {
        skippedEmpty += 1;
        continue;
      }
      ready.push({ id: row.id, text });
    }
    if (!ready.length) continue;

    try {
      const vectors = await embedTexts(ready.map((r) => r.text));
      for (let j = 0; j < ready.length; j += 1) {
        const embedding = vectors[j];
        const id = ready[j]?.id;
        if (!embedding || !id) {
          failed += 1;
          continue;
        }
        try {
          await db
            .update(mentorEvents)
            .set({ embedding })
            .where(eq(mentorEvents.id, id));
          embedded += 1;
        } catch (err) {
          failed += 1;
          console.warn(
            "[mentor-rag] embed write failed",
            id,
            err instanceof Error ? err.message : err,
          );
        }
      }
    } catch (err) {
      failed += ready.length;
      console.warn(
        "[mentor-rag] embed batch failed",
        err instanceof Error ? err.message : err,
      );
    }
  }

  return { scanned: rows.length, embedded, failed, skippedEmpty };
}

export type RetrievedParticle = {
  id: string;
  mentorSourceId: string;
  mentorHandle: string;
  /** X tweet id for deep links */
  externalId: string;
  kind: MentorEventKind;
  text: string | null;
  hasMedia: boolean;
  whyTag: string | null;
  whyReason: string | null;
  score: number;
};

export function xStatusUrl(handle: string | null | undefined, externalId: string | null | undefined) {
  const id = externalId?.trim();
  if (!id || !/^\d+$/.test(id)) return null;
  const h = (handle ?? "").replace(/^@/, "").trim();
  return h ? `https://x.com/${h}/status/${id}` : `https://x.com/i/status/${id}`;
}

export async function retrieveMentorContext(opts: {
  ownedAccountId: string;
  query: string;
  limit?: number;
  kinds?: MentorEventKind[];
}) {
  const db = getDb();
  const limit = Math.min(24, Math.max(1, opts.limit ?? 12));
  const query = opts.query.trim();
  if (!query) {
    return {
      brief: null as MentorBriefJson | null,
      particles: [] as RetrievedParticle[],
      query: "",
    };
  }

  const [blended] = await db
    .select({ briefJson: mentorBriefs.briefJson })
    .from(mentorBriefs)
    .where(
      and(
        eq(mentorBriefs.ownedAccountId, opts.ownedAccountId),
        eq(mentorBriefs.briefKind, "blended"),
      ),
    )
    .limit(1);

  let particles: RetrievedParticle[] = [];
  try {
    const [queryEmbedding] = await embedTexts([query]);
    if (queryEmbedding) {
      const distance = cosineDistance(mentorEvents.embedding, queryEmbedding);
      const rows = await db
        .select({
          id: mentorEvents.id,
          mentorSourceId: mentorEvents.mentorSourceId,
          mentorHandle: sourceAccounts.handle,
          externalId: mentorEvents.externalId,
          kind: mentorEvents.kind,
          text: mentorEvents.text,
          hasMedia: mentorEvents.hasMedia,
          contextJson: mentorEvents.contextJson,
          distance,
        })
        .from(mentorEvents)
        .innerJoin(sourceAccounts, eq(sourceAccounts.id, mentorEvents.mentorSourceId))
        .where(
          and(
            eq(mentorEvents.ownedAccountId, opts.ownedAccountId),
            isNotNull(mentorEvents.embedding),
            opts.kinds?.length ? inArray(mentorEvents.kind, opts.kinds) : undefined,
          ),
        )
        .orderBy(distance)
        .limit(limit);

      particles = rows.map((r) => ({
        id: r.id,
        mentorSourceId: r.mentorSourceId,
        mentorHandle: r.mentorHandle,
        externalId: r.externalId,
        kind: r.kind,
        text: r.text,
        hasMedia: r.hasMedia === 1,
        whyTag:
          typeof r.contextJson?.whyTag === "string" ? r.contextJson.whyTag : null,
        whyReason:
          typeof r.contextJson?.whyReason === "string" ? r.contextJson.whyReason : null,
        score: Math.max(0, 1 - Number(r.distance ?? 1)),
      }));
    }
  } catch (err) {
    console.warn(
      "[mentor-rag] retrieve failed — falling back to recent events",
      err instanceof Error ? err.message : err,
    );
  }

  // Fallback when no embeddings yet: recent text events.
  if (!particles.length) {
    const recent = await db
      .select({
        id: mentorEvents.id,
        mentorSourceId: mentorEvents.mentorSourceId,
        mentorHandle: sourceAccounts.handle,
        externalId: mentorEvents.externalId,
        kind: mentorEvents.kind,
        text: mentorEvents.text,
        hasMedia: mentorEvents.hasMedia,
        contextJson: mentorEvents.contextJson,
      })
      .from(mentorEvents)
      .innerJoin(sourceAccounts, eq(sourceAccounts.id, mentorEvents.mentorSourceId))
      .where(eq(mentorEvents.ownedAccountId, opts.ownedAccountId))
      .orderBy(desc(mentorEvents.ingestedAt))
      .limit(limit);
    particles = recent.map((r) => ({
      id: r.id,
      mentorSourceId: r.mentorSourceId,
      mentorHandle: r.mentorHandle,
      externalId: r.externalId,
      kind: r.kind,
      text: r.text,
      hasMedia: r.hasMedia === 1,
      whyTag:
        typeof r.contextJson?.whyTag === "string" ? r.contextJson.whyTag : null,
      whyReason:
        typeof r.contextJson?.whyReason === "string" ? r.contextJson.whyReason : null,
      score: 0,
    }));
  }

  return {
    brief: blended?.briefJson ?? null,
    particles,
    query,
  };
}
