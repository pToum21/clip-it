import { and, eq } from "drizzle-orm";
import { getDb, mentorBriefs, type MentorBriefJson } from "@clipsey/db";

const LIST_KEYS = [
  "voiceTraits",
  "topics",
  "toneNotes",
  "contentMixNotes",
  "quoteStyleNotes",
  "replyStyleNotes",
  "ownThreadReplyNotes",
  "avoidNotes",
  "tweakHints",
  "sampleHooks",
] as const;

type ListKey = (typeof LIST_KEYS)[number];

export type MentorBriefPatch = {
  summary?: string | null;
  longDescription?: string | null;
  voiceTraits?: string[];
  topics?: string[];
  toneNotes?: string[];
  contentMixNotes?: string[];
  quoteStyleNotes?: string[];
  replyStyleNotes?: string[];
  ownThreadReplyNotes?: string[];
  avoidNotes?: string[];
  tweakHints?: string[];
  sampleHooks?: string[];
  cadence?: MentorBriefJson["cadence"];
};

function cleanNotes(items: string[] | undefined, max: number, maxLen = 220): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items ?? []) {
    const note = String(raw ?? "").trim();
    if (!note) continue;
    const key = note.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(note.slice(0, maxLen));
    if (out.length >= max) break;
  }
  return out;
}

function listMax(key: ListKey): number {
  if (key === "voiceTraits") return 16;
  if (key === "sampleHooks") return 20;
  if (key === "topics") return 20;
  return 16;
}

/** Patch the blended persona brief for an owned account (Knowledge / training lab edits). */
export async function updateBlendedMentorBrief(
  ownedAccountId: string,
  patch: MentorBriefPatch,
) {
  const db = getDb();
  const [existing] = await db
    .select()
    .from(mentorBriefs)
    .where(
      and(eq(mentorBriefs.ownedAccountId, ownedAccountId), eq(mentorBriefs.briefKind, "blended")),
    )
    .limit(1);

  if (!existing) {
    return { ok: false as const, error: "blended brief not found — run observe first" };
  }

  const prior = existing.briefJson ?? {};
  const nowIso = new Date().toISOString();
  const next: MentorBriefJson = { ...prior };

  if (patch.summary !== undefined) {
    const summary = patch.summary?.trim() || undefined;
    next.summary = summary;
  }
  if (patch.longDescription !== undefined) {
    const longDescription = patch.longDescription?.trim() || undefined;
    next.longDescription = longDescription;
  }

  for (const key of LIST_KEYS) {
    if (patch[key] !== undefined) {
      next[key] = cleanNotes(patch[key], listMax(key));
    }
  }

  if (patch.cadence !== undefined && patch.cadence) {
    const c = patch.cadence;
    next.cadence = {
      ...(prior.cadence ?? {}),
      ...(c.postsPerDay != null ? { postsPerDay: Number(c.postsPerDay) } : {}),
      ...(c.quotesPerDay != null ? { quotesPerDay: Number(c.quotesPerDay) } : {}),
      ...(c.repostsPerDay != null ? { repostsPerDay: Number(c.repostsPerDay) } : {}),
      ...(c.repliesPerDay != null ? { repliesPerDay: Number(c.repliesPerDay) } : {}),
      ...(c.mediaShare != null ? { mediaShare: Number(c.mediaShare) } : {}),
      ...(c.sampleDays != null ? { sampleDays: Number(c.sampleDays) } : {}),
      ...(c.eventCount != null ? { eventCount: Number(c.eventCount) } : {}),
      ...(Array.isArray(c.peakHoursEt)
        ? {
            peakHoursEt: c.peakHoursEt
              .map((h) => Number(h))
              .filter((h) => Number.isFinite(h) && h >= 0 && h <= 23),
          }
        : {}),
    };
  }

  next.humanEditedAt = nowIso;
  next.updatedAt = nowIso;
  next.updateLog = [
    {
      at: nowIso,
      eventCount: existing.eventCount,
      summaryDelta: "Human edited persona fields in Knowledge training lab.",
    },
    ...(prior.updateLog ?? []),
  ].slice(0, 12);

  const [updated] = await db
    .update(mentorBriefs)
    .set({
      briefJson: next,
      updatedAt: new Date(),
    })
    .where(eq(mentorBriefs.id, existing.id))
    .returning({
      id: mentorBriefs.id,
      briefJson: mentorBriefs.briefJson,
      eventCount: mentorBriefs.eventCount,
      updatedAt: mentorBriefs.updatedAt,
    });

  return {
    ok: true as const,
    brief: updated.briefJson,
    eventCount: updated.eventCount,
    updatedAt: updated.updatedAt.toISOString(),
  };
}
