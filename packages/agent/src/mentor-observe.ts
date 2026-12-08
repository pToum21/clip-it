import { and, desc, eq, sql } from "drizzle-orm";
import {
  agentEvents,
  getDb,
  mentorBriefs,
  mentorEvents,
  ownedAccounts,
  sourceAccounts,
  watchlistItems,
  type MentorBriefJson,
  type MentorEventKind,
  type MentorEventMetrics,
  type OAuthTokens,
} from "@clipsey/db";
import { MENTOR_MAX_PER_OWNED, MENTOR_OBSERVE_DAYS } from "@clipsey/shared";
import {
  fetchXMentorTimeline,
  lookupXUserByUsername,
  type MentorTimelineTweet,
} from "@clipsey/platforms";
import { llmConfigured } from "./llm";
import OpenAI from "openai";

function openaiClient() {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  return new OpenAI({ apiKey: key });
}

function openaiModel() {
  return process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini";
}

function cleanHandle(handle: string) {
  return handle.replace(/^@/, "").trim().toLowerCase();
}

function metricsFromTweet(m: MentorTimelineTweet["metrics"]): MentorEventMetrics {
  return {
    likeCount: m.likeCount,
    replyCount: m.replyCount,
    repostCount: m.repostCount,
    quoteCount: m.quoteCount,
    impressionCount: m.impressionCount,
    bookmarkCount: m.bookmarkCount,
  };
}

function parentAgeMinutes(createdAtOnX: Date | null, parentCreated?: string) {
  if (!createdAtOnX || !parentCreated) return undefined;
  const parent = new Date(parentCreated).getTime();
  if (Number.isNaN(parent)) return undefined;
  return Math.max(0, Math.round((createdAtOnX.getTime() - parent) / 60_000));
}

function heuristicWhyTag(tweet: MentorTimelineTweet): { tag: string; reason: string } {
  const likes = tweet.parentMetrics?.likeCount ?? tweet.metrics.likeCount ?? 0;
  const impressions = tweet.parentMetrics?.impressionCount ?? 0;
  if (tweet.kind === "repost") {
    return {
      tag: likes >= 5000 ? "repost_amplify_viral" : "repost_pure_amplify",
      reason: `Repost with parent ~${likes} likes`,
    };
  }
  if (tweet.kind === "quote") {
    if (tweet.parentHasMedia) {
      return {
        tag: likes >= 2000 ? "quote_rising_or_viral_media" : "quote_add_take_media",
        reason: "Quote with media parent",
      };
    }
    return { tag: "quote_add_take", reason: "Quote text take" };
  }
  if (tweet.kind === "reply") {
    const ownThread =
      tweet.conversationId &&
      tweet.parentAuthorId &&
      tweet.parentId &&
      tweet.text.toLowerCase().includes("@" + (tweet.parentAuthorId || ""));
    if (tweet.parentAuthorId && tweet.conversationId === tweet.parentId) {
      // weak signal — still tag own-thread-ish replies separately in brief
    }
    void ownThread;
    if (likes >= 1000 || impressions >= 20_000) {
      return { tag: "reply_on_hot_post", reason: "Reply under high-engagement parent" };
    }
    return { tag: "reply_engage", reason: "Reply" };
  }
  if (tweet.hasMedia) {
    return { tag: "original_media", reason: "Original with media" };
  }
  return { tag: "original_text", reason: "Original text post" };
}

async function llmWhyTag(
  tweet: MentorTimelineTweet,
): Promise<{ tag: string; reason: string } | null> {
  const openai = openaiClient();
  if (!openai || !llmConfigured()) return null;
  try {
    const completion = await openai.chat.completions.create({
      model: openaiModel(),
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You label why a hype-culture X mentor likely took an action. Return JSON {tag, reason}. tag is snake_case from: original_media, original_text, quote_add_take, quote_rising_or_viral_media, repost_pure_amplify, repost_amplify_viral, reply_on_hot_post, reply_engage, own_thread_reply, rising_video, already_viral, same_niche_account. reason is one short sentence.",
        },
        {
          role: "user",
          content: JSON.stringify({
            kind: tweet.kind,
            text: tweet.text.slice(0, 400),
            hasMedia: tweet.hasMedia,
            metrics: tweet.metrics,
            parentText: tweet.parentText?.slice(0, 300),
            parentHasMedia: tweet.parentHasMedia,
            parentMetrics: tweet.parentMetrics,
          }),
        },
      ],
    });
    const raw = completion.choices[0]?.message?.content ?? "{}";
    const parsed = JSON.parse(raw) as { tag?: string; reason?: string };
    if (!parsed.tag) return null;
    return {
      tag: String(parsed.tag).slice(0, 64),
      reason: String(parsed.reason ?? "").slice(0, 240),
    };
  } catch {
    return null;
  }
}

function computeCadence(
  rows: Array<{ kind: string; createdAtOnX: Date | null; hasMedia: number }>,
): MentorBriefJson["cadence"] {
  if (!rows.length) return { eventCount: 0, sampleDays: 0 };
  const times = rows
    .map((r) => r.createdAtOnX?.getTime())
    .filter((t): t is number => typeof t === "number" && !Number.isNaN(t));
  const minT = times.length ? Math.min(...times) : Date.now();
  const maxT = times.length ? Math.max(...times) : Date.now();
  const sampleDays = Math.max(1, (maxT - minT) / (24 * 60 * 60 * 1000));
  const countKind = (k: string) => rows.filter((r) => r.kind === k).length;
  const hourCounts = new Array(24).fill(0) as number[];
  for (const t of times) {
    // Approximate ET as UTC-5 for peak hours (good enough for observe UI)
    const hourEt = (new Date(t).getUTCHours() - 5 + 24) % 24;
    hourCounts[hourEt] += 1;
  }
  const peakHoursEt = hourCounts
    .map((c, h) => ({ c, h }))
    .sort((a, b) => b.c - a.c)
    .slice(0, 3)
    .filter((x) => x.c > 0)
    .map((x) => x.h);
  return {
    postsPerDay: countKind("post") / sampleDays,
    quotesPerDay: countKind("quote") / sampleDays,
    repostsPerDay: countKind("repost") / sampleDays,
    repliesPerDay: countKind("reply") / sampleDays,
    peakHoursEt,
    mediaShare: rows.filter((r) => r.hasMedia).length / rows.length,
    sampleDays,
    eventCount: rows.length,
  };
}

async function llmPersonaSummary(input: {
  cadence: MentorBriefJson["cadence"];
  topWhyTags: Array<{ tag: string; count: number }>;
  sampleHooks: string[];
}): Promise<Partial<MentorBriefJson> | null> {
  const openai = openaiClient();
  if (!openai || !llmConfigured()) return null;
  try {
    const completion = await openai.chat.completions.create({
      model: openaiModel(),
      temperature: 0.4,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You summarize a blended hype-culture X mentor persona for Clipsey observe mode. Return JSON {summary, toneNotes:string[], ownThreadReplyNotes:string[]}. Be concrete and short. No markdown.",
        },
        {
          role: "user",
          content: JSON.stringify(input),
        },
      ],
    });
    const raw = completion.choices[0]?.message?.content ?? "{}";
    const parsed = JSON.parse(raw) as {
      summary?: string;
      toneNotes?: string[];
      ownThreadReplyNotes?: string[];
    };
    return {
      summary: parsed.summary?.slice(0, 600),
      toneNotes: (parsed.toneNotes ?? []).slice(0, 6).map((s) => String(s).slice(0, 120)),
      ownThreadReplyNotes: (parsed.ownThreadReplyNotes ?? [])
        .slice(0, 4)
        .map((s) => String(s).slice(0, 160)),
    };
  } catch {
    return null;
  }
}

async function ensureObserveWindow(ownedId: string) {
  const db = getDb();
  const [owned] = await db
    .select()
    .from(ownedAccounts)
    .where(eq(ownedAccounts.id, ownedId))
    .limit(1);
  if (!owned) return null;
  if (owned.observeStartedAt) return owned;
  const started = new Date();
  const until = new Date(started.getTime() + MENTOR_OBSERVE_DAYS * 24 * 60 * 60 * 1000);
  const [updated] = await db
    .update(ownedAccounts)
    .set({
      observeStartedAt: started,
      observeUntil: until,
      xMentorMode: 1,
      actionQueueEnabled: 0,
      updatedAt: new Date(),
    })
    .where(eq(ownedAccounts.id, ownedId))
    .returning();
  return updated ?? owned;
}

async function upsertEvent(input: {
  ownedAccountId: string;
  mentorSourceId: string;
  tweet: MentorTimelineTweet;
  why: { tag: string; reason: string };
}) {
  const db = getDb();
  const createdAtOnX = input.tweet.createdAt ? new Date(input.tweet.createdAt) : null;
  const values = {
    ownedAccountId: input.ownedAccountId,
    mentorSourceId: input.mentorSourceId,
    externalId: input.tweet.id,
    kind: input.tweet.kind as MentorEventKind,
    text: input.tweet.text.slice(0, 2000),
    hasMedia: input.tweet.hasMedia ? 1 : 0,
    metricsJson: metricsFromTweet(input.tweet.metrics),
    contextJson: {
      parentId: input.tweet.parentId,
      parentAuthorId: input.tweet.parentAuthorId,
      parentText: input.tweet.parentText?.slice(0, 500),
      parentHasMedia: input.tweet.parentHasMedia,
      parentMetrics: input.tweet.parentMetrics
        ? metricsFromTweet(input.tweet.parentMetrics)
        : undefined,
      parentAgeMinutes: parentAgeMinutes(createdAtOnX),
      whyTag: input.why.tag,
      whyReason: input.why.reason,
    },
    createdAtOnX,
    ingestedAt: new Date(),
  };

  const [existing] = await db
    .select({ id: mentorEvents.id })
    .from(mentorEvents)
    .where(
      and(
        eq(mentorEvents.ownedAccountId, input.ownedAccountId),
        eq(mentorEvents.externalId, input.tweet.id),
      ),
    )
    .limit(1);

  if (existing) {
    await db
      .update(mentorEvents)
      .set({
        metricsJson: values.metricsJson,
        contextJson: values.contextJson,
        text: values.text,
        hasMedia: values.hasMedia,
        kind: values.kind,
      })
      .where(eq(mentorEvents.id, existing.id));
    return { inserted: false };
  }

  await db.insert(mentorEvents).values(values);
  return { inserted: true };
}

async function refreshBriefs(ownedAccountId: string) {
  const db = getDb();
  const owned = await ensureObserveWindow(ownedAccountId);
  if (!owned?.observeStartedAt) return;

  const observeDays =
    (Date.now() - owned.observeStartedAt.getTime()) / (24 * 60 * 60 * 1000);

  const events = await db
    .select()
    .from(mentorEvents)
    .where(eq(mentorEvents.ownedAccountId, ownedAccountId))
    .orderBy(desc(mentorEvents.createdAtOnX))
    .limit(2000);

  const byMentor = new Map<string, typeof events>();
  for (const e of events) {
    const list = byMentor.get(e.mentorSourceId) ?? [];
    list.push(e);
    byMentor.set(e.mentorSourceId, list);
  }

  const tagCounts = new Map<string, number>();
  for (const e of events) {
    const tag = e.contextJson?.whyTag;
    if (!tag) continue;
    tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  }
  const topWhyTags = [...tagCounts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const sampleHooks = events
    .filter((e) => e.kind === "post" || e.kind === "quote")
    .map((e) => (e.text ?? "").trim())
    .filter((t) => t.length > 8)
    .slice(0, 12);

  const cadence = computeCadence(
    events.map((e) => ({
      kind: e.kind,
      createdAtOnX: e.createdAtOnX,
      hasMedia: e.hasMedia,
    })),
  );

  const llmBits = await llmPersonaSummary({ cadence, topWhyTags, sampleHooks });
  const blended: MentorBriefJson = {
    summary:
      llmBits?.summary ??
      `Observing ${events.length} mentor actions over ~${observeDays.toFixed(1)} days.`,
    cadence,
    topWhyTags,
    toneNotes: llmBits?.toneNotes ?? [],
    sampleHooks: sampleHooks.slice(0, 6),
    ownThreadReplyNotes: llmBits?.ownThreadReplyNotes ?? [],
    updatedAt: new Date().toISOString(),
  };

  const [existingBlended] = await db
    .select()
    .from(mentorBriefs)
    .where(
      and(eq(mentorBriefs.ownedAccountId, ownedAccountId), eq(mentorBriefs.briefKind, "blended")),
    )
    .limit(1);

  if (existingBlended) {
    await db
      .update(mentorBriefs)
      .set({
        briefJson: blended,
        observeDays,
        eventCount: events.length,
        mentorSourceId: null,
        updatedAt: new Date(),
      })
      .where(eq(mentorBriefs.id, existingBlended.id));
  } else {
    await db.insert(mentorBriefs).values({
      ownedAccountId,
      mentorSourceId: null,
      briefKind: "blended",
      briefJson: blended,
      observeDays,
      eventCount: events.length,
    });
  }

  for (const [mentorId, list] of byMentor) {
    const mCadence = computeCadence(
      list.map((e) => ({
        kind: e.kind,
        createdAtOnX: e.createdAtOnX,
        hasMedia: e.hasMedia,
      })),
    );
    const mTags = new Map<string, number>();
    for (const e of list) {
      const tag = e.contextJson?.whyTag;
      if (!tag) continue;
      mTags.set(tag, (mTags.get(tag) ?? 0) + 1);
    }
    const brief: MentorBriefJson = {
      summary: `${list.length} events · ~${(mCadence?.postsPerDay ?? 0).toFixed(1)} posts/day`,
      cadence: mCadence,
      topWhyTags: [...mTags.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5),
      sampleHooks: list
        .filter((e) => e.kind === "post" || e.kind === "quote")
        .map((e) => (e.text ?? "").trim())
        .filter(Boolean)
        .slice(0, 4),
      updatedAt: new Date().toISOString(),
    };

    const [existing] = await db
      .select()
      .from(mentorBriefs)
      .where(
        and(
          eq(mentorBriefs.ownedAccountId, ownedAccountId),
          eq(mentorBriefs.briefKind, "mentor"),
          eq(mentorBriefs.mentorSourceId, mentorId),
        ),
      )
      .limit(1);

    if (existing) {
      await db
        .update(mentorBriefs)
        .set({
          briefJson: brief,
          observeDays,
          eventCount: list.length,
          updatedAt: new Date(),
        })
        .where(eq(mentorBriefs.id, existing.id));
    } else {
      await db.insert(mentorBriefs).values({
        ownedAccountId,
        mentorSourceId: mentorId,
        briefKind: "mentor",
        briefJson: brief,
        observeDays,
        eventCount: list.length,
      });
    }
  }
}

export type MentorObserveProgress = {
  level?: "info" | "warn" | "error";
  message: string;
};

/** Ingest one owned X account's mentors (watchlist sources on platform x). */
export async function observeMentorsForOwned(
  ownedAccountId: string,
  opts?: {
    limit?: number;
    onProgress?: (event: MentorObserveProgress) => void;
  },
) {
  const log = (message: string, level: MentorObserveProgress["level"] = "info") => {
    opts?.onProgress?.({ message, level });
  };

  const db = getDb();
  const owned = await ensureObserveWindow(ownedAccountId);
  if (!owned) return { ok: false as const, error: "owned account not found" };
  if (owned.platform !== "x") {
    return { ok: false as const, error: "mentor observe is X-only" };
  }
  if (!owned.oauthTokens?.accessToken) {
    return { ok: false as const, error: "connect X OAuth on this account to observe mentors" };
  }

  // Phase 1 hard rule
  if (owned.actionQueueEnabled) {
    await db
      .update(ownedAccounts)
      .set({ actionQueueEnabled: 0, updatedAt: new Date() })
      .where(eq(ownedAccounts.id, ownedAccountId));
  }

  const mentors = await db
    .select({
      source: sourceAccounts,
    })
    .from(watchlistItems)
    .innerJoin(sourceAccounts, eq(watchlistItems.sourceAccountId, sourceAccounts.id))
    .where(eq(watchlistItems.ownedAccountId, ownedAccountId));

  const xMentors = mentors
    .filter((m) => m.source.platform === "x")
    .slice(0, MENTOR_MAX_PER_OWNED);
  let tokens = owned.oauthTokens as OAuthTokens;
  let inserted = 0;
  let seen = 0;
  let skippedKnown = 0;
  const errors: string[] = [];

  // Cost-aware observe:
  // - First / thin history: one page of last 40 (fill KB).
  // - Caught up: since_id so X only returns tweets newer than what we have
  //   (still one request, but not a full re-download of known posts).
  // - Known IDs never get LLM why-tags.
  const pageSize = opts?.limit ?? 40;
  log(
    `Start @${cleanHandle(owned.handle)} · ${xMentors.length} mentors · page ${pageSize} (since_id when caught up)`,
  );

  let mentorIndex = 0;
  for (const { source } of xMentors) {
    mentorIndex += 1;
    const handle = cleanHandle(source.handle);
    try {
      const knownRows = await db
        .select({
          externalId: mentorEvents.externalId,
          createdAtOnX: mentorEvents.createdAtOnX,
        })
        .from(mentorEvents)
        .where(
          and(
            eq(mentorEvents.ownedAccountId, ownedAccountId),
            eq(mentorEvents.mentorSourceId, source.id),
          ),
        );
      const known = new Set(knownRows.map((r) => r.externalId));
      const newestKnown = knownRows
        .slice()
        .sort((a, b) => {
          const at = a.createdAtOnX?.getTime() ?? 0;
          const bt = b.createdAtOnX?.getTime() ?? 0;
          if (bt !== at) return bt - at;
          // Snowflake ids are chronological; compare as BigInt when possible.
          try {
            const d = BigInt(b.externalId) - BigInt(a.externalId);
            return d > BigInt(0) ? 1 : d < BigInt(0) ? -1 : 0;
          } catch {
            return b.externalId.localeCompare(a.externalId);
          }
        })[0]?.externalId;

      // Fill first ~40, then only ask X for strictly newer posts.
      const caughtUp = known.size >= 40 && Boolean(newestKnown);
      const sinceId = caughtUp ? newestKnown : undefined;
      const maxResults = pageSize;

      const research = (source.researchJson ?? {}) as Record<string, unknown>;
      let userId = typeof research.xUserId === "string" ? research.xUserId : null;
      if (!userId) {
        log(
          `[${mentorIndex}/${xMentors.length}] @${handle} — resolving X user id…`,
        );
        const looked = await lookupXUserByUsername({
          tokens,
          username: handle,
        });
        tokens = looked.tokens;
        userId = looked.userId;
        await db
          .update(sourceAccounts)
          .set({
            researchJson: { ...research, xUserId: userId },
            updatedAt: new Date(),
          })
          .where(eq(sourceAccounts.id, source.id));
      }

      log(
        `[${mentorIndex}/${xMentors.length}] @${handle} — ${
          sinceId ? `incremental since ${sinceId}` : `full page (known ${known.size})`
        }…`,
      );

      const timeline = await fetchXMentorTimeline({
        tokens,
        userId,
        maxResults,
        sinceId,
      });
      tokens = timeline.tokens;
      log(`@${handle} — ${timeline.tweets.length} posts returned from X`);

      let mentorInserted = 0;
      for (const tweet of timeline.tweets) {
        seen += 1;
        if (known.has(tweet.id)) {
          skippedKnown += 1;
          continue;
        }
        const why = (await llmWhyTag(tweet)) ?? heuristicWhyTag(tweet);
        const result = await upsertEvent({
          ownedAccountId,
          mentorSourceId: source.id,
          tweet,
          why,
        });
        if (result.inserted) {
          inserted += 1;
          mentorInserted += 1;
          known.add(tweet.id);
          log(`@${handle} +1 ${tweet.kind} · ${why.tag}`);
        }
      }
      log(`@${handle} done · +${mentorInserted} new`);
    } catch (err) {
      const msg =
        `@${handle}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200);
      errors.push(msg);
      log(msg, "error");
    }
  }

  // Persist refreshed tokens
  await db
    .update(ownedAccounts)
    .set({ oauthTokens: tokens, updatedAt: new Date() })
    .where(eq(ownedAccounts.id, ownedAccountId));

  log("Refreshing cadence + persona brief…");
  await refreshBriefs(ownedAccountId);

  await db.insert(agentEvents).values({
    ownedAccountId,
    kind: "mentor_observe",
    message: `observed ${xMentors.length} mentors · +${inserted} new / ${seen} scanned · ${skippedKnown} known skipped${
      errors.length ? ` · ${errors.length} errors` : ""
    }`,
  });

  log(
    `Complete · +${inserted} new · ${skippedKnown} known skipped · ${errors.length} errors`,
    errors.length ? "warn" : "info",
  );

  return {
    ok: true as const,
    mentors: xMentors.length,
    inserted,
    seen,
    skippedKnown,
    maxResults: pageSize,
    errors,
  };
}

/** Run observe for all X mentor-mode owned accounts. */
export async function runMentorObserveTick(opts?: {
  ownedAccountId?: string;
  limit?: number;
  onProgress?: (event: MentorObserveProgress) => void;
}) {
  const db = getDb();
  const rows = opts?.ownedAccountId
    ? await db
        .select()
        .from(ownedAccounts)
        .where(eq(ownedAccounts.id, opts.ownedAccountId))
    : await db
        .select()
        .from(ownedAccounts)
        .where(and(eq(ownedAccounts.platform, "x"), eq(ownedAccounts.xMentorMode, 1)));

  const results = [];
  for (const row of rows) {
    opts?.onProgress?.({ message: `Account ${row.handle}` });
    results.push({
      ownedAccountId: row.id,
      handle: row.handle,
      ...(await observeMentorsForOwned(row.id, {
        limit: opts?.limit,
        onProgress: opts?.onProgress,
      })),
    });
  }
  return {
    accounts: results.length,
    inserted: results.reduce((n, r) => n + (typeof r.inserted === "number" ? r.inserted : 0), 0),
    skippedKnown: results.reduce(
      (n, r) => n + (typeof r.skippedKnown === "number" ? r.skippedKnown : 0),
      0,
    ),
    results,
  };
}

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

    // Count from mentor_events directly — brief join can lag / miss and showed 0 in UI.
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
