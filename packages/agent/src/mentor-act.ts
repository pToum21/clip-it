import { and, desc, eq, inArray } from "drizzle-orm";
import {
  getDb,
  mentorActionProposals,
  mentorBriefs,
  mentorEvents,
  ownedAccounts,
  sourceAccounts,
  type MentorActionKind,
  type MentorBriefJson,
} from "@clipsey/db";
import OpenAI from "openai";
import { fetchXHomeTimeline, type HomeTimelineTweet } from "@clipsey/platforms";
import {
  draftEmojiGuidance,
  draftsMissRequiredEmoji,
  llmConfigured,
  openaiChatSampling,
  openaiDraftModel,
  stripAiDashes,
} from "./llm";
import { retrieveMentorContext, xStatusUrl } from "./mentor-rag";
import { buildOriginalPostDrafts } from "./original-posts";
import { factCheckForPrompt, factCheckSources, factCheckSummary } from "./fact-check";

function feedEngagementScore(t: HomeTimelineTweet) {
  const m = t.metrics ?? {};
  return (
    (m.likeCount ?? 0) * 1 +
    (m.replyCount ?? 0) * 3 +
    (m.repostCount ?? 0) * 2 +
    (m.quoteCount ?? 0) * 2 +
    (t.hasMedia ? 8 : 0)
  );
}

function pickHomeOpportunities(tweets: HomeTimelineTweet[], limit = 8) {
  return [...tweets]
    .filter((t) => (t.text ?? "").trim().length > 0)
    .sort((a, b) => feedEngagementScore(b) - feedEngagementScore(a))
    .slice(0, limit);
}

/** X self-serve: reply/quote only when the target post @mentions the owned account. */
function tweetMentionsHandle(text: string, handle: string) {
  const h = handle.replace(/^@/, "").trim().toLowerCase();
  if (!h) return false;
  return new RegExp(`(^|[^A-Za-z0-9_])@${h}(?![A-Za-z0-9_])`, "i").test(text);
}

function openaiClient() {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  return new OpenAI({ apiKey: key });
}

async function recentProposeMemory(ownedAccountId: string) {
  const db = getDb();
  const rows = await db
    .select({
      kind: mentorActionProposals.kind,
      state: mentorActionProposals.state,
      draftText: mentorActionProposals.draftText,
      targetExternalId: mentorActionProposals.targetExternalId,
      contextJson: mentorActionProposals.contextJson,
    })
    .from(mentorActionProposals)
    .where(eq(mentorActionProposals.ownedAccountId, ownedAccountId))
    .orderBy(desc(mentorActionProposals.createdAt))
    .limit(250);

  const usedTargets = new Set<string>();
  const recentDrafts: string[] = [];
  const recentAllDrafts: string[] = [];
  let awaitingTextPost = false;
  let awaitingClipPost = false;

  for (const row of rows) {
    const target = row.targetExternalId?.trim();
    if (target) usedTargets.add(target);
    const draft = row.draftText?.trim();
    if (draft) recentAllDrafts.push(draft);
    if (draft && row.kind === "post") recentDrafts.push(draft);
    if (row.state === "awaiting_approval" && row.kind === "post") {
      if (row.contextJson?.clipId || row.contextJson?.needsMedia) awaitingClipPost = true;
      else awaitingTextPost = true;
    }
  }

  return { usedTargets, recentDrafts, recentAllDrafts, awaitingTextPost, awaitingClipPost };
}

function briefForPrompt(brief: MentorBriefJson | null) {
  if (!brief) return null;
  return {
    summary: brief.summary,
    longDescription: brief.longDescription,
    voiceTraits: brief.voiceTraits,
    topics: brief.topics,
    toneNotes: [
      ...(brief.toneNotes ?? []),
      "Emoji house style is about 30% of drafts. Follow emojiStyle for this draft.",
    ],
    contentMixNotes: brief.contentMixNotes,
    quoteStyleNotes: brief.quoteStyleNotes,
    replyStyleNotes: brief.replyStyleNotes,
    ownThreadReplyNotes: brief.ownThreadReplyNotes,
    avoidNotes: brief.avoidNotes,
    sampleHooks: brief.sampleHooks?.slice(0, 8),
    cadence: brief.cadence,
    kindBreakdown: brief.kindBreakdown,
    tweakHints: brief.tweakHints,
    humanEditedAt: brief.humanEditedAt,
  };
}

type LlmProposal = {
  kind?: string;
  draftText?: string | null;
  targetExternalId?: string | null;
  targetUrl?: string | null;
  targetText?: string | null;
  targetAuthorHandle?: string | null;
  mediaEventId?: string | null;
  source?: string | null;
  rationale?: string;
  confidence?: number;
};

const ACTION_KINDS = new Set<MentorActionKind>(["post", "reply", "repost", "quote"]);

/**
 * KB-driven propose tick: retrieve context + ask LLM what Clipsey should do next.
 * Always queues awaiting_approval — never publishes.
 */
export async function runMentorProposeTick(opts?: {
  ownedAccountId?: string;
  /** Free-text opportunity / situation (home feed item, topic, etc.). */
  opportunity?: string;
  maxProposals?: number;
}) {
  const db = getDb();
  const maxProposals = Math.min(5, Math.max(1, opts?.maxProposals ?? 2));

  const [owned] = opts?.ownedAccountId
    ? await db
        .select()
        .from(ownedAccounts)
        .where(and(eq(ownedAccounts.id, opts.ownedAccountId), eq(ownedAccounts.platform, "x")))
        .limit(1)
    : await db.select().from(ownedAccounts).where(eq(ownedAccounts.platform, "x")).limit(1);
  if (!owned) return { ok: false as const, error: "no X owned account" };
  if (!owned.oauthTokens?.accessToken) {
    return { ok: false as const, error: "Connect X OAuth on /ACCOUNTS to scan the home timeline" };
  }

  // Live engagement surface: home timeline of accounts we follow.
  let homeTweets: HomeTimelineTweet[] = [];
  let tokens = owned.oauthTokens;
  try {
    const home = await fetchXHomeTimeline({
      tokens,
      maxResults: Number(process.env.MENTOR_HOME_TIMELINE_LIMIT ?? 40),
    });
    homeTweets = home.tweets;
    tokens = home.tokens;
    await db
      .update(ownedAccounts)
      .set({ oauthTokens: tokens, updatedAt: new Date() })
      .where(eq(ownedAccounts.id, owned.id));
  } catch (err) {
    console.warn(
      "[mentor-act] home timeline fetch failed",
      err instanceof Error ? err.message : err,
    );
  }

  const ownedHandle = owned.handle.replace(/^@/, "");
  const memory = await recentProposeMemory(owned.id);
  const unusedHomeTweets = homeTweets.filter((t) => !memory.usedTargets.has(t.id));
  const feedOpps = pickHomeOpportunities(unusedHomeTweets, 12).map((t) => ({
    ...t,
    canReply: tweetMentionsHandle(t.text, ownedHandle),
  }));
  const replyEligible = feedOpps.filter((t) => t.canReply);
  const opportunity =
    opts?.opportunity?.trim() ||
    [
      "Propose the next organic X actions for this creator persona.",
      feedOpps.length
        ? "Use homeTimelineOpportunities for engagement targets (real feed posts)."
        : "Home timeline unavailable — skip feed engagements.",
      "Prefer real feed engagements (reply/quote/repost). Original posts are drafted separately.",
      "Use knowledgeParticles for voice/style evidence, not as fake live targets unless no timeline.",
      "Follow persona profile, cadence, kind mix, voice traits, tone, and content mix. Sound like a real person, never a mentor or bot.",
    ].join(" ");

  const ragQuery = [
    opportunity,
    ...feedOpps.slice(0, 4).map((t) => t.text.slice(0, 180)),
  ]
    .filter(Boolean)
    .join("\n");

  const [ctx, feedFactChecks] = await Promise.all([
    retrieveMentorContext({
      ownedAccountId: owned.id,
      query: ragQuery,
      limit: 14,
    }),
    factCheckSources(
      feedOpps.map((tweet) => ({
        id: tweet.id,
        author: tweet.authorHandle ? `@${tweet.authorHandle.replace(/^@/, "")}` : null,
        text: tweet.text,
      })),
    ),
  ]);
  const factCheckById = new Map(feedFactChecks.map((note) => [note.id, note]));

  const openai = openaiClient();
  if (!openai || !llmConfigured()) {
    return { ok: false as const, error: "OPENAI_API_KEY required to propose actions" };
  }
  const draftClient = openai;

  const draftModel = openaiDraftModel();
  const feedUserPayload = {
    opportunity,
    ownedHandle: `@${ownedHandle}`,
    persona: briefForPrompt(ctx.brief),
    emojiStyle: draftEmojiGuidance(memory.recentAllDrafts, maxProposals),
    alreadyUsedTweetIds: [...memory.usedTargets].slice(0, 80),
    homeTimelineOpportunities: feedOpps.map((t) => ({
      tweetId: t.id,
      author: t.authorHandle ? `@${t.authorHandle.replace(/^@/, "")}` : null,
      text: t.text.slice(0, 400),
      canReply: t.canReply,
      hasMedia: t.hasMedia,
      likes: t.metrics.likeCount ?? 0,
      replies: t.metrics.replyCount ?? 0,
      reposts: t.metrics.repostCount ?? 0,
      url: t.authorHandle
        ? xStatusUrl(t.authorHandle, t.id)
        : `https://x.com/i/status/${t.id}`,
    })),
    knowledgeParticles: ctx.particles.map((p) => ({
      id: p.id,
      tweetId: p.externalId,
      mentor: p.mentorHandle,
      kind: p.kind,
      text: p.text,
      hasMedia: p.hasMedia,
      whyTag: p.whyTag,
      url: xStatusUrl(p.mentorHandle, p.externalId),
      score: Number(p.score.toFixed(3)),
    })),
    factChecks: feedFactChecks.map((note) => ({
      tweetId: note.id,
      ...factCheckForPrompt(note),
    })),
  };

  async function draftFeedProposals(temperature: number, emojiRetry = false) {
    const completion = await draftClient.chat.completions.create({
      model: draftModel,
      ...openaiChatSampling(draftModel, { temperature }),
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: [
            "You are Clipsey's action planner for an X (Twitter) creator account.",
            "Mentors/knowledgeParticles teach HOW to sound. homeTimelineOpportunities are WHAT to engage with right now.",
            `Owned handle: @${ownedHandle}.`,
            "Prefer reply/quote/repost against homeTimelineOpportunities when the feed is present (human will send reply/quote in X).",
            "canReply=true means X API could also send that reply; still fine to propose either way.",
            "Do not propose kind=post. Original text posts and clip posts are drafted separately.",
            "Decide WHEN, WHAT, HOW to sound, and what is likely to perform.",
            "Never call yourself a mentor/coach/advisor. Never invent fake news.",
            "factChecks are helper notes from a web search. They do not decide the joke, voice, or angle.",
            "Use them to avoid stating a contradicted or unclear claim as fact, and to get a named person right.",
            "Do not write a fact-check, news recap, or citation. If a check is missing or thin, draft from the source post as usual.",
            "draftText must sound like a real person on X: casual, punchy, no corporate polish.",
            "Never use em dashes, en dashes, or ' - '/' -- ' as separators in draftText (that reads as AI). Prefer commas, periods, or line breaks. Hyphenated words like high-energy are fine.",
            draftEmojiGuidance(memory.recentAllDrafts, maxProposals),
            ...(emojiRetry
              ? [
                  "The previous proposals had zero emoji. This retry must include exactly one fitting emoji on one draftText.",
                ]
              : []),
            "Return JSON: { proposals: [{ kind, draftText, targetExternalId, targetUrl, targetText, targetAuthorHandle, mediaEventId, source, rationale, confidence }] }",
            "source should be home_timeline for feed engagements.",
            "kind must be reply|repost|quote. confidence is 0-1.",
            "For reply/quote/repost: targetExternalId MUST be a numeric tweetId from homeTimelineOpportunities when available.",
            "Never reuse a tweetId from alreadyUsedTweetIds. Those were already proposed, approved, or rejected.",
            `Return 1 to ${maxProposals} proposals.`,
            "If homeTimelineOpportunities is non-empty, include at least one reply, quote, or repost aimed at the feed.",
          ].join(" "),
        },
        {
          role: "user",
          content: JSON.stringify(feedUserPayload),
        },
      ],
    });
    const raw = completion.choices[0]?.message?.content ?? "{}";
    try {
      return JSON.parse(raw) as { proposals?: LlmProposal[] };
    } catch {
      return null;
    }
  }

  let parsed = await draftFeedProposals(0.55);
  if (!parsed) {
    return { ok: false as const, error: "LLM returned invalid JSON" };
  }
  let proposals = (parsed.proposals ?? []).slice(0, maxProposals);
  if (
    draftsMissRequiredEmoji(
      proposals.map((p) => p.draftText ?? ""),
      memory.recentAllDrafts,
    )
  ) {
    const retry = await draftFeedProposals(0.8, true);
    if (retry?.proposals?.length) {
      parsed = retry;
      proposals = (retry.proposals ?? []).slice(0, maxProposals);
    }
  }
  const inserted: string[] = [];
  const particleById = new Map(ctx.particles.map((p) => [p.id, p]));
  const particleByTweet = new Map(ctx.particles.map((p) => [p.externalId, p]));
  const feedById = new Map(feedOpps.map((t) => [t.id, t]));

  for (const p of proposals) {
    let kind = String(p.kind ?? "").toLowerCase() as MentorActionKind;
    if (!ACTION_KINDS.has(kind)) continue;
    let draftText = p.draftText?.trim()
      ? stripAiDashes(p.draftText).slice(0, 280)
      : null;
    if ((kind === "post" || kind === "reply" || kind === "quote") && !draftText) continue;

    const usedEventIds = ctx.particles.slice(0, 8).map((x) => x.id);
    const confidence = Math.max(0, Math.min(1, Number(p.confidence ?? 0.5)));

    let targetExternalId = p.targetExternalId?.trim() || null;
    let targetHandle = p.targetAuthorHandle?.trim() || undefined;
    let targetText = p.targetText?.trim()?.slice(0, 500) || undefined;
    let targetUrl = p.targetUrl?.trim() || undefined;
    let source: "home_timeline" | "kb" | "manual" | "streamscharts" | "twitch" | "kick" =
      p.source === "home_timeline" ||
      p.source === "kb" ||
      p.source === "manual" ||
      p.source === "streamscharts" ||
      p.source === "twitch" ||
      p.source === "kick"
        ? p.source
        : kind === "post"
          ? "kb"
          : feedOpps.length
            ? "home_timeline"
            : "kb";

    // Original posts are drafted separately from KB + top clips.
    if (kind === "post") continue;
    if (targetExternalId && memory.usedTargets.has(targetExternalId)) {
      targetExternalId = null;
      targetUrl = undefined;
      targetText = undefined;
      targetHandle = undefined;
    }

    // Prefer live feed tweet ids for engagement actions.
    if (targetExternalId && feedById.has(targetExternalId)) {
      const hit = feedById.get(targetExternalId)!;
      source = "home_timeline";
      targetHandle = targetHandle || (hit.authorHandle ? `@${hit.authorHandle}` : undefined);
      targetText = targetText || hit.text.slice(0, 500);
      targetUrl =
        targetUrl ||
        xStatusUrl(hit.authorHandle, hit.id) ||
        `https://x.com/i/status/${hit.id}`;
    } else if (targetExternalId && particleById.has(targetExternalId)) {
      const hit = particleById.get(targetExternalId)!;
      targetExternalId = hit.externalId;
      targetHandle = targetHandle || hit.mentorHandle;
      targetText = targetText || hit.text?.slice(0, 500) || undefined;
      if (source !== "home_timeline") source = "kb";
      // Prefer live feed for reply/quote; skip KB-only engagement targets.
      if (kind === "reply" || kind === "quote") continue;
    } else if (targetExternalId && particleByTweet.has(targetExternalId)) {
      const hit = particleByTweet.get(targetExternalId)!;
      targetHandle = targetHandle || hit.mentorHandle;
      targetText = targetText || hit.text?.slice(0, 500) || undefined;
      if (source !== "home_timeline") source = "kb";
      if (kind === "reply" || kind === "quote") continue;
    } else if (!targetExternalId && (kind === "reply" || kind === "quote" || kind === "repost")) {
      const hit =
        (kind === "reply" || kind === "quote" ? replyEligible[0] : null) ?? feedOpps[0] ?? null;
      if (hit && !memory.usedTargets.has(hit.id)) {
        targetExternalId = hit.id;
        source = "home_timeline";
        targetHandle = hit.authorHandle ? `@${hit.authorHandle}` : undefined;
        targetText = hit.text.slice(0, 500);
        targetUrl = xStatusUrl(hit.authorHandle, hit.id) ?? `https://x.com/i/status/${hit.id}`;
      } else if (kind === "repost" && ctx.particles[0]) {
        const kb = ctx.particles[0];
        targetExternalId = kb.externalId;
        targetHandle = kb.mentorHandle;
        targetText = kb.text?.slice(0, 500) || undefined;
        source = "kb";
      } else {
        continue;
      }
    }

    if (targetExternalId && memory.usedTargets.has(targetExternalId)) continue;
    if (targetExternalId) memory.usedTargets.add(targetExternalId);

    if (!targetUrl) {
      targetUrl = xStatusUrl(targetHandle, targetExternalId) ?? undefined;
    }

    let mediaParticle =
      p.mediaEventId && particleById.get(p.mediaEventId.trim())
        ? particleById.get(p.mediaEventId.trim())
        : undefined;

    if (mediaParticle && !mediaParticle.hasMedia) mediaParticle = undefined;

    const [row] = await db
      .insert(mentorActionProposals)
      .values({
        ownedAccountId: owned.id,
        kind,
        draftText,
        targetExternalId,
        rationale: p.rationale?.trim()?.slice(0, 800) || null,
        confidence,
        usedEventIds,
        contextJson: {
          targetUrl,
          targetText,
          targetAuthorHandle: targetHandle,
          opportunityQuery: opportunity.slice(0, 500),
          peakHourHint: ctx.brief?.cadence?.peakHoursEt?.[0],
          mediaEventId: mediaParticle?.id,
          mediaExternalId: mediaParticle?.externalId,
          mediaHandle: mediaParticle?.mentorHandle,
          needsMedia: Boolean(mediaParticle),
          source,
          factCheck: factCheckSummary(factCheckById.get(targetExternalId ?? "")) || undefined,
        },
        state: "awaiting_approval",
      })
      .returning({ id: mentorActionProposals.id });

    if (row) {
      inserted.push(row.id);
      if (draftText) memory.recentAllDrafts.unshift(draftText);
    }
  }

  let originalClipError: string | undefined;
  let originalClipCount = 0;
  try {
    const originals = await buildOriginalPostDrafts({
      ownedAccountId: owned.id,
      ownedHandle,
      skipTextPost: memory.awaitingTextPost,
      skipClipPost: memory.awaitingClipPost,
      recentDrafts: memory.recentAllDrafts,
    });
    originalClipError = originals.clipError;
    originalClipCount = originals.clipCount;
    for (const draft of originals.drafts) {
      const [row] = await db
        .insert(mentorActionProposals)
        .values({
          ownedAccountId: owned.id,
          kind: "post",
          draftText: draft.draftText,
          targetExternalId: null,
          rationale: draft.rationale,
          confidence: draft.confidence,
          usedEventIds: draft.usedEventIds,
          contextJson: draft.contextJson,
          state: "awaiting_approval",
        })
        .returning({ id: mentorActionProposals.id });
      if (row) inserted.push(row.id);
    }
  } catch (err) {
    originalClipError = err instanceof Error ? err.message : String(err);
    console.warn("[mentor-act] original post drafts failed", originalClipError);
  }

  return {
    ok: true as const,
    ownedAccountId: owned.id,
    proposed: inserted.length,
    proposalIds: inserted,
    particleCount: ctx.particles.length,
    homeTimelineCount: homeTweets.length,
    feedOpportunityCount: feedOpps.length,
    hadBrief: Boolean(ctx.brief),
    originalClipCount,
    originalClipError,
  };
}

export type MentorActionCite = {
  id: string;
  externalId: string;
  mentorHandle: string;
  kind: string;
  text: string | null;
  url: string | null;
  hasMedia: boolean;
};

export async function listMentorActionProposals(opts?: {
  ownedAccountId?: string;
  states?: Array<
    | "awaiting_approval"
    | "published"
    | "skipped"
    | "failed"
    | "approved"
    | "rejected"
    | "needs_work"
    | "publishing"
  >;
  limit?: number;
}) {
  const db = getDb();
  const limit = Math.min(100, Math.max(1, opts?.limit ?? 40));
  const states = opts?.states?.length
    ? opts.states
    : (["awaiting_approval"] as const);

  const rows = await db
    .select()
    .from(mentorActionProposals)
    .where(
      and(
        opts?.ownedAccountId
          ? eq(mentorActionProposals.ownedAccountId, opts.ownedAccountId)
          : undefined,
        inArray(mentorActionProposals.state, [...states]),
      ),
    )
    .orderBy(desc(mentorActionProposals.createdAt))
    .limit(limit);

  const citeIds = [...new Set(rows.flatMap((r) => r.usedEventIds ?? []))];
  const citeMap = new Map<string, MentorActionCite>();
  if (citeIds.length) {
    const cites = await db
      .select({
        id: mentorEvents.id,
        externalId: mentorEvents.externalId,
        mentorHandle: sourceAccounts.handle,
        kind: mentorEvents.kind,
        text: mentorEvents.text,
        hasMedia: mentorEvents.hasMedia,
      })
      .from(mentorEvents)
      .innerJoin(sourceAccounts, eq(sourceAccounts.id, mentorEvents.mentorSourceId))
      .where(inArray(mentorEvents.id, citeIds));
    for (const c of cites) {
      citeMap.set(c.id, {
        id: c.id,
        externalId: c.externalId,
        mentorHandle: c.mentorHandle,
        kind: c.kind,
        text: c.text,
        url: xStatusUrl(c.mentorHandle, c.externalId),
        hasMedia: c.hasMedia === 1,
      });
    }
  }

  return rows.map((r) => {
    const cites = (r.usedEventIds ?? [])
      .map((id) => citeMap.get(id))
      .filter(Boolean) as MentorActionCite[];
    const targetUrl =
      r.contextJson?.targetUrl ||
      xStatusUrl(r.contextJson?.targetAuthorHandle, r.targetExternalId);
    const publishedUrl = xStatusUrl(null, r.publishedExternalId);
    return {
      ...r,
      targetUrl,
      publishedUrl,
      cites,
    };
  });
}

async function recordProposalFeedback(input: {
  ownedAccountId: string;
  verdict: "approved" | "rejected" | "needs_work";
  kind: string;
  draftText: string | null;
  rationale: string | null;
  feedbackNote?: string | null;
  feedbackGood?: string | null;
  feedbackGap?: string | null;
}) {
  const db = getDb();
  const [blended] = await db
    .select()
    .from(mentorBriefs)
    .where(
      and(
        eq(mentorBriefs.ownedAccountId, input.ownedAccountId),
        eq(mentorBriefs.briefKind, "blended"),
      ),
    )
    .limit(1);
  if (!blended) return;

  const nowIso = new Date().toISOString();
  const prior = blended.briefJson ?? {};
  const snippet = (input.draftText ?? "").trim().slice(0, 120);
  const why = input.feedbackNote?.trim().slice(0, 240) || "";
  const good = input.feedbackGood?.trim().slice(0, 240) || "";
  const gap = input.feedbackGap?.trim().slice(0, 240) || "";
  const summaryDelta =
    input.verdict === "approved"
      ? `Human APPROVED a ${input.kind} proposal${snippet ? `: "${snippet}"` : ""}${why ? ` (${why})` : ""}.`
      : input.verdict === "needs_work"
        ? `Human marked a ${input.kind} proposal NEEDS WORK${snippet ? `: "${snippet}"` : ""}${
            good || gap ? ` (good: ${good || "n/a"}; not enough: ${gap || "n/a"})` : ""
          }.`
        : `Human REJECTED a ${input.kind} proposal${snippet ? `: "${snippet}"` : ""}${why ? ` — why: ${why}` : ""}.`;

  const tweakHints =
    input.verdict === "approved"
      ? [
          why
            ? `Keep ${input.kind}s when: ${why}${snippet ? ` (e.g. "${snippet}")` : ""}`
            : `Keep leaning into ${input.kind}s like: ${snippet || input.rationale || "approved style"}`,
          ...(prior.tweakHints ?? []),
        ].slice(0, 10)
      : input.verdict === "needs_work"
        ? [
            good
              ? `Keep what worked on ${input.kind}s: ${good}${snippet ? ` (e.g. "${snippet}")` : ""}`
              : `A ${input.kind} was close but not approved${snippet ? `: "${snippet}"` : ""}`,
            gap
              ? `Needs work on ${input.kind}s: ${gap}${snippet ? ` (e.g. "${snippet}")` : ""}`
              : `Do not approve a ${input.kind} that is only partly there`,
            ...(prior.tweakHints ?? []),
          ].slice(0, 10)
        : [
            why
              ? `Avoid ${input.kind}s when: ${why}${snippet ? ` (e.g. "${snippet}")` : ""}`
              : `Avoid ${input.kind} drafts like: ${snippet || input.rationale || "rejected style"}`,
            ...(prior.tweakHints ?? []),
          ].slice(0, 10);

  const avoidNotes =
    input.verdict === "rejected"
      ? [
          why
            ? `Rejected ${input.kind} — ${why}${snippet ? `: "${snippet}"` : ""}`
            : `Rejected ${input.kind}: ${snippet || input.rationale || "poor fit"}`,
          ...(prior.avoidNotes ?? []),
        ].slice(0, 12)
      : input.verdict === "needs_work" && gap
        ? [
            `Needs work ${input.kind} — ${gap}${snippet ? `: "${snippet}"` : ""}`,
            ...(prior.avoidNotes ?? []),
          ].slice(0, 12)
        : prior.avoidNotes;

  const toneNotes =
    input.verdict === "approved" && why
      ? [`Approved ${input.kind} — ${why}${snippet ? `: "${snippet}"` : ""}`, ...(prior.toneNotes ?? [])].slice(
          0,
          16,
        )
      : input.verdict === "needs_work" && good
        ? [
            `Needs work ${input.kind}, keep this: ${good}${snippet ? `: "${snippet}"` : ""}`,
            ...(prior.toneNotes ?? []),
          ].slice(0, 16)
        : prior.toneNotes;

  const next: MentorBriefJson = {
    ...prior,
    tweakHints,
    avoidNotes,
    toneNotes,
    humanEditedAt: prior.humanEditedAt ?? nowIso,
    updatedAt: nowIso,
    updateLog: [
      {
        at: nowIso,
        eventCount: blended.eventCount,
        summaryDelta,
      },
      ...(prior.updateLog ?? []),
    ].slice(0, 12),
  };

  await db
    .update(mentorBriefs)
    .set({ briefJson: next, updatedAt: new Date() })
    .where(eq(mentorBriefs.id, blended.id));
}

export async function updateMentorActionProposal(
  id: string,
  patch: {
    draftText?: string | null;
    state?: "awaiting_approval" | "skipped" | "approved" | "rejected" | "needs_work";
    feedbackNote?: string;
    feedbackGood?: string;
    feedbackGap?: string;
  },
) {
  const db = getDb();
  const [existing] = await db
    .select()
    .from(mentorActionProposals)
    .where(eq(mentorActionProposals.id, id))
    .limit(1);
  if (!existing) return { ok: false as const, error: "proposal not found" };

  const feedbackGood = patch.feedbackGood?.trim().slice(0, 240) || "";
  const feedbackGap = patch.feedbackGap?.trim().slice(0, 240) || "";
  if (patch.state === "needs_work" && (!feedbackGood || !feedbackGap)) {
    return {
      ok: false as const,
      error: "needs work requires what was good and why it was not good enough",
    };
  }
  const needsWorkNote =
    patch.state === "needs_work"
      ? `Good: ${feedbackGood}. Not good enough: ${feedbackGap}`.slice(0, 500)
      : patch.feedbackNote?.trim()?.slice(0, 400) || undefined;

  const updates: Partial<typeof mentorActionProposals.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (patch.draftText !== undefined) {
    updates.draftText = patch.draftText?.trim()
      ? stripAiDashes(patch.draftText).slice(0, 280)
      : null;
  }
  if (patch.state) {
    updates.state = patch.state;
    updates.decidedAt = new Date();
    if (patch.state === "approved" || patch.state === "rejected" || patch.state === "needs_work") {
      updates.contextJson = {
        ...(existing.contextJson ?? {}),
        humanFeedback: patch.state,
        feedbackNote: needsWorkNote,
        ...(patch.state === "needs_work"
          ? { feedbackGood, feedbackGap }
          : { feedbackGood: undefined, feedbackGap: undefined }),
      };
    }
  }

  const [updated] = await db
    .update(mentorActionProposals)
    .set(updates)
    .where(eq(mentorActionProposals.id, id))
    .returning();

  if (patch.state === "approved" || patch.state === "rejected" || patch.state === "needs_work") {
    await recordProposalFeedback({
      ownedAccountId: existing.ownedAccountId,
      verdict: patch.state,
      kind: existing.kind,
      draftText: updates.draftText !== undefined ? updates.draftText ?? null : existing.draftText,
      rationale: existing.rationale,
      feedbackNote: needsWorkNote,
      feedbackGood: patch.state === "needs_work" ? feedbackGood : undefined,
      feedbackGap: patch.state === "needs_work" ? feedbackGap : undefined,
    });
  }

  return { ok: true as const, proposal: updated };
}

export async function getMentorActionProposal(id: string) {
  const db = getDb();
  const [row] = await db
    .select()
    .from(mentorActionProposals)
    .where(eq(mentorActionProposals.id, id))
    .limit(1);
  return row ?? null;
}

export async function markMentorActionPublished(
  id: string,
  publishedExternalId: string | null,
  opts?: { via?: "api" | "browser" | "manual_handoff" },
) {
  const db = getDb();
  const [existing] = await db
    .select()
    .from(mentorActionProposals)
    .where(eq(mentorActionProposals.id, id))
    .limit(1);
  if (!existing) return null;

  const [updated] = await db
    .update(mentorActionProposals)
    .set({
      state: "published",
      // Never clobber a known status id with null (early CreateTweet ack).
      publishedExternalId: publishedExternalId ?? existing.publishedExternalId,
      publishedAt: existing.publishedAt ?? new Date(),
      updatedAt: new Date(),
      error: null,
      contextJson: {
        ...(existing.contextJson ?? {}),
        publishVia: opts?.via ?? "api",
      },
    })
    .where(eq(mentorActionProposals.id, id))
    .returning();
  return updated ?? null;
}

/** Human sent reply/quote in the X app after handoff (or UI stuck after a live post). */
export async function markMentorActionManualPosted(
  id: string,
  opts?: { publishedUrlOrId?: string | null },
) {
  const existing = await getMentorActionProposal(id);
  if (!existing) return { ok: false as const, error: "proposal not found" };
  if (
    existing.state === "rejected" ||
    existing.state === "needs_work" ||
    existing.state === "skipped"
  ) {
    return { ok: false as const, error: "proposal was dismissed" };
  }
  if (existing.state === "published" && existing.publishedExternalId) {
    return { ok: true as const, alreadyPublished: true, proposal: existing };
  }
  const raw = opts?.publishedUrlOrId?.trim() || "";
  const fromUrl = raw.match(/(?:status\/|statuses\/)(\d{5,})/i)?.[1] || null;
  const fromBare = /^\d{5,}$/.test(raw) ? raw : null;
  const publishedExternalId =
    fromUrl || fromBare || existing.publishedExternalId || null;
  const updated = await markMentorActionPublished(id, publishedExternalId, {
    via: "manual_handoff",
  });
  return { ok: true as const, alreadyPublished: false, proposal: updated };
}

/** Clear a stuck PUBLISHING row so /POST LIVE can run again (post never confirmed). */
export async function unlockMentorActionPublishing(id: string) {
  const db = getDb();
  const existing = await getMentorActionProposal(id);
  if (!existing) return { ok: false as const, error: "proposal not found" };
  if (existing.state === "published") {
    return { ok: false as const, error: "already published" };
  }
  if (existing.state !== "publishing" && existing.state !== "failed") {
    return { ok: false as const, error: `cannot unlock from state ${existing.state}` };
  }
  const [updated] = await db
    .update(mentorActionProposals)
    .set({
      state: "approved",
      error: null,
      updatedAt: new Date(),
    })
    .where(eq(mentorActionProposals.id, id))
    .returning();
  return { ok: true as const, proposal: updated };
}

export async function markMentorActionFailed(id: string, error: string) {
  const db = getDb();
  const existing = await getMentorActionProposal(id);
  // Never clobber a successful publish (retry after X already accepted can race).
  // A published row with no status id was an early ack — X can still reject it.
  if (existing?.state === "published" && existing.publishedExternalId) {
    console.warn(
      `[mentor-act] skip markFailed — already published id=${id}: ${error.slice(0, 120)}`,
    );
    return existing;
  }
  const [updated] = await db
    .update(mentorActionProposals)
    .set({
      state: "failed",
      error: error.slice(0, 500),
      publishedExternalId: null,
      publishedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(mentorActionProposals.id, id))
    .returning();
  return updated ?? null;
}
