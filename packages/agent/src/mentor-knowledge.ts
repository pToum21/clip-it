import { desc, eq } from "drizzle-orm";
import {
  getDb,
  mentorEvents,
  sourceAccounts,
  type MentorEventKind,
  type MentorEventMetrics,
} from "@clipsey/db";
import { getMentorObserveStatus } from "./mentor-status";

export type KnowledgeParticle = {
  id: string;
  mentorSourceId: string;
  mentorHandle: string;
  kind: MentorEventKind;
  text: string | null;
  hasMedia: boolean;
  whyTag: string | null;
  whyReason: string | null;
  parentText: string | null;
  metrics: MentorEventMetrics;
  createdAtOnX: string | null;
  ingestedAt: string;
  /** Unit sphere-ish position for the cloud (stable per id). */
  position: [number, number, number];
};

function hash01(input: string) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

/** Deterministic cloud position clustered lightly by mentor + why tag. */
function particlePosition(id: string, mentorHandle: string, whyTag: string | null): [number, number, number] {
  const mentorAngle = hash01(`m:${mentorHandle}`) * Math.PI * 2;
  const mentorRadius = 1.6 + hash01(`mr:${mentorHandle}`) * 1.4;
  const tagLift = whyTag ? (hash01(`t:${whyTag}`) - 0.5) * 1.8 : 0;
  const jitterR = 0.35 + hash01(`r:${id}`) * 0.85;
  const jitterA = hash01(`a:${id}`) * Math.PI * 2;
  const jitterY = (hash01(`y:${id}`) - 0.5) * 1.4;

  const x = Math.cos(mentorAngle) * mentorRadius + Math.cos(jitterA) * jitterR;
  const z = Math.sin(mentorAngle) * mentorRadius + Math.sin(jitterA) * jitterR;
  const y = tagLift + jitterY;
  return [x, y, z];
}

export async function getMentorKnowledge(opts?: {
  ownedAccountId?: string;
  limit?: number;
}) {
  const db = getDb();
  // Soft cap for the 3D cloud — high enough to show the full observe KB.
  const limit = Math.min(5000, Math.max(40, opts?.limit ?? 2000));

  const status = await getMentorObserveStatus(opts?.ownedAccountId);
  const account = status.accounts[0] ?? null;
  if (!account) {
    return { account: null, particles: [] as KnowledgeParticle[], mentors: [] as string[] };
  }

  const rows = await db
    .select({
      id: mentorEvents.id,
      mentorSourceId: mentorEvents.mentorSourceId,
      kind: mentorEvents.kind,
      text: mentorEvents.text,
      hasMedia: mentorEvents.hasMedia,
      metricsJson: mentorEvents.metricsJson,
      contextJson: mentorEvents.contextJson,
      createdAtOnX: mentorEvents.createdAtOnX,
      ingestedAt: mentorEvents.ingestedAt,
      handle: sourceAccounts.handle,
    })
    .from(mentorEvents)
    .innerJoin(sourceAccounts, eq(mentorEvents.mentorSourceId, sourceAccounts.id))
    .where(eq(mentorEvents.ownedAccountId, account.ownedAccountId))
    .orderBy(desc(mentorEvents.ingestedAt))
    .limit(limit);

  const particles: KnowledgeParticle[] = rows.map((row) => {
    const whyTag =
      typeof row.contextJson?.whyTag === "string" ? row.contextJson.whyTag : null;
    const whyReason =
      typeof row.contextJson?.whyReason === "string" ? row.contextJson.whyReason : null;
    const parentText =
      typeof row.contextJson?.parentText === "string" ? row.contextJson.parentText : null;
    const handle = row.handle.replace(/^@/, "").toLowerCase();
    return {
      id: row.id,
      mentorSourceId: row.mentorSourceId,
      mentorHandle: handle,
      kind: row.kind,
      text: row.text,
      hasMedia: row.hasMedia === 1,
      whyTag,
      whyReason,
      parentText,
      metrics: row.metricsJson ?? {},
      createdAtOnX: row.createdAtOnX?.toISOString() ?? null,
      ingestedAt: row.ingestedAt.toISOString(),
      position: particlePosition(row.id, handle, whyTag),
    };
  });

  const mentors = [
    ...new Set(particles.map((p) => p.mentorHandle)),
  ].sort((a, b) => a.localeCompare(b));

  return {
    account,
    particles,
    mentors,
    totals: {
      eventsShown: particles.length,
      eventsTotal: account.eventCount,
    },
  };
}
