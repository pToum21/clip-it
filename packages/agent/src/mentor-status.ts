import { and, desc, eq, sql } from "drizzle-orm";
import {
  agentEvents,
  getDb,
  mentorBriefs,
  mentorEvents,
  ownedAccounts,
  sourceAccounts,
  watchlistItems,
} from "@clipsey/db";
import { MENTOR_OBSERVE_DAYS } from "@clipsey/shared";

/** Read-only mentor observe status — no OpenAI import (safe for Next/Turbopack pages). */
export async function getMentorObserveStatus(ownedAccountId?: string) {
  const db = getDb();
  const ownedRows = ownedAccountId
    ? await db.select().from(ownedAccounts).where(eq(ownedAccounts.id, ownedAccountId))
    : await db.select().from(ownedAccounts).where(eq(ownedAccounts.platform, "x"));

  const out = [];
  for (const owned of ownedRows) {
    const started = owned.observeStartedAt;
    const observeDays = started
      ? (Date.now() - started.getTime()) / (24 * 60 * 60 * 1000)
      : 0;
    const [{ value: eventCount, lastIngestedAt }] = await db
      .select({
        value: sql<number>`count(*)::int`,
        lastIngestedAt: sql<Date | null>`max(${mentorEvents.ingestedAt})`,
      })
      .from(mentorEvents)
      .where(eq(mentorEvents.ownedAccountId, owned.id));

    const [blended] = await db
      .select()
      .from(mentorBriefs)
      .where(
        and(eq(mentorBriefs.ownedAccountId, owned.id), eq(mentorBriefs.briefKind, "blended")),
      )
      .limit(1);

    const [lastObserve] = await db
      .select({
        createdAt: agentEvents.createdAt,
        message: agentEvents.message,
      })
      .from(agentEvents)
      .where(
        and(eq(agentEvents.ownedAccountId, owned.id), eq(agentEvents.kind, "mentor_observe")),
      )
      .orderBy(desc(agentEvents.createdAt))
      .limit(1);

    const mentorRows = await db
      .select({
        source: sourceAccounts,
        brief: mentorBriefs,
      })
      .from(watchlistItems)
      .innerJoin(sourceAccounts, eq(watchlistItems.sourceAccountId, sourceAccounts.id))
      .leftJoin(
        mentorBriefs,
        and(
          eq(mentorBriefs.ownedAccountId, owned.id),
          eq(mentorBriefs.mentorSourceId, sourceAccounts.id),
          eq(mentorBriefs.briefKind, "mentor"),
        ),
      )
      .where(eq(watchlistItems.ownedAccountId, owned.id));

    const perMentorCounts = await db
      .select({
        mentorSourceId: mentorEvents.mentorSourceId,
        value: sql<number>`count(*)::int`,
      })
      .from(mentorEvents)
      .where(eq(mentorEvents.ownedAccountId, owned.id))
      .groupBy(mentorEvents.mentorSourceId);
    const countByMentor = new Map(
      perMentorCounts.map((r) => [r.mentorSourceId, Number(r.value) || 0]),
    );

    out.push({
      ownedAccountId: owned.id,
      handle: owned.handle,
      platform: owned.platform,
      xMentorMode: owned.xMentorMode,
      actionQueueEnabled: owned.actionQueueEnabled,
      observeStartedAt: started?.toISOString() ?? null,
      observeUntil: owned.observeUntil?.toISOString() ?? null,
      observeDays,
      observeDayLabel: started
        ? `day ${Math.min(MENTOR_OBSERVE_DAYS, Math.max(1, Math.ceil(observeDays)))}/${MENTOR_OBSERVE_DAYS}`
        : "not started",
      learningComplete: observeDays >= MENTOR_OBSERVE_DAYS,
      eventCount: Number(eventCount) || 0,
      lastIngestedAt:
        lastIngestedAt instanceof Date
          ? lastIngestedAt.toISOString()
          : lastIngestedAt
            ? new Date(lastIngestedAt as string | number).toISOString()
            : null,
      lastObserveAt: lastObserve?.createdAt?.toISOString() ?? null,
      lastObserveMessage: lastObserve?.message ?? null,
      briefUpdatedAt: blended?.updatedAt?.toISOString() ?? null,
      blendedBrief: blended?.briefJson ?? null,
      mentors: mentorRows.map((m) => ({
        id: m.source.id,
        handle: m.source.handle,
        eventCount: countByMentor.get(m.source.id) ?? m.brief?.eventCount ?? 0,
        brief: m.brief?.briefJson ?? null,
      })),
    });
  }
  return { accounts: out };
}
