import { desc, eq } from "drizzle-orm";
import {
  getDb,
  mentorActionProposals,
  type MentorActionContext,
  type MentorBriefJson,
} from "@clipsey/db";
import OpenAI from "openai";
import {
  captionTooSimilarToSource,
  draftEmojiGuidance,
  draftHasEmoji,
  draftNeedsEmoji,
  llmConfigured,
  openaiChatSampling,
  openaiDraftModel,
  openaiObserveModel,
  stripAiDashes,
} from "./llm";
import { factCheckForPrompt, factCheckSources, factCheckSummary } from "./fact-check";
import { retrieveMentorContext } from "./mentor-rag";

export type TopClip = {
  rank: number;
  clipId: string;
  channel: string;
  title: string;
  views: number | null;
  durationSeconds: number | null;
  createdLabel: string | null;
  language: string | null;
  game: string | null;
  clipUrl: string;
  thumbnailUrl?: string | null;
  platform: "twitch" | "kick";
};

const NSFW_RE =
  /\b(nsfw|onlyfans|only fans|porn|nude|nudes|naked|strip(?:per| club)?|past(?:y|ies)|sex(?:y| tape)?|xxx|bikini|lingerie|thong|topless|boobs?|hentai|horny)\b/i;
const ADULT_CATEGORY_RE =
  /\b(pools?,?\s*hot tubs?|bikinis?|18\+|mature)\b/i;
const safetyCache = new Map<string, boolean>();

function openaiClient() {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  return new OpenAI({ apiKey: key });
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

async function usedClipIds(ownedAccountId: string) {
  const db = getDb();
  const rows = await db
    .select({
      contextJson: mentorActionProposals.contextJson,
    })
    .from(mentorActionProposals)
    .where(eq(mentorActionProposals.ownedAccountId, ownedAccountId))
    .orderBy(desc(mentorActionProposals.createdAt))
    .limit(250);
  const ids = new Set<string>();
  for (const row of rows) {
    const id = row.contextJson?.clipId?.trim();
    if (id) ids.add(id);
  }
  return ids;
}

function draftRepeatsRecent(draftText: string, recentDrafts: string[]) {
  return recentDrafts.some((prior) => captionTooSimilarToSource(draftText, prior));
}

function draftMissesRequiredEmoji(draftText: string, recentDrafts: string[]) {
  return draftNeedsEmoji(recentDrafts) && !draftHasEmoji(draftText);
}

function usableStreamerName(channel: string | null | undefined) {
  const name = (channel ?? "").trim();
  if (name.length < 2) return "";
  if (/^(unknown|n\/a|null|kick|twitch|clip)$/i.test(name)) return "";
  if (/^clip_/i.test(name)) return "";
  return name;
}

function compactName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function captionMentionsStreamer(caption: string, channel: string | null | undefined) {
  const name = usableStreamerName(channel);
  if (!name) return true;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`(^|[^A-Za-z0-9])${escaped}([^A-Za-z0-9]|$)`, "i").test(caption)) {
    return true;
  }
  const compactNeedle = compactName(name);
  return compactNeedle.length >= 3 && compactName(caption).includes(compactNeedle);
}

function workerClipBase() {
  return (
    process.env.WORKER_PUBLISH_URL?.replace(/\/$/, "") ||
    process.env.WORKER_URL?.replace(/\/$/, "") ||
    null
  );
}

async function listKickClipsFromWorker(limit: number): Promise<TopClip[]> {
  const base = workerClipBase();
  if (!base) {
    throw new Error("WORKER_URL is required to list top Kick clips from the browse page");
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (process.env.WORKER_SHARED_SECRET) {
    headers["x-clipsey-worker-key"] = process.env.WORKER_SHARED_SECRET;
  }
  const res = await fetch(`${base}/brain/clips/kick`, {
    method: "POST",
    headers,
    body: JSON.stringify({ limit }),
    signal: AbortSignal.timeout(150_000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    clips?: TopClip[];
    error?: string;
  };
  if (!res.ok) {
    throw new Error(json.error || `Kick clip list failed (${res.status})`);
  }
  return (json.clips ?? []).map((clip) => ({ ...clip, platform: "kick" as const }));
}

function clipTextUnsafe(clip: TopClip) {
  return (
    NSFW_RE.test(`${clip.title} ${clip.channel} ${clip.game ?? ""}`) ||
    ADULT_CATEGORY_RE.test(clip.game ?? "")
  );
}

function imageMime(buf: Buffer, headerType: string | null) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  if (buf.length >= 6 && buf.subarray(0, 3).toString("ascii") === "GIF") return "image/gif";
  if (headerType?.startsWith("image/")) return headerType.split(";")[0]!.trim();
  return null;
}

async function thumbnailDataUrl(url: string) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(12_000),
    headers: { "user-agent": "Mozilla/5.0" },
  });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  const type = imageMime(buf, res.headers.get("content-type"));
  if (!type || !buf.length) return null;
  return `data:${type};base64,${buf.toString("base64")}`;
}

async function clipThumbnailSafe(clip: TopClip) {
  if (clipTextUnsafe(clip)) return false;
  const cacheKey = `${clip.platform}:${clip.clipId}`;
  const cached = safetyCache.get(cacheKey);
  if (cached != null) return cached;

  const openai = openaiClient();
  const thumbnailUrl = clip.thumbnailUrl?.trim();
  if (!openai || !thumbnailUrl) {
    safetyCache.set(cacheKey, false);
    return false;
  }

  try {
    const dataUrl = await thumbnailDataUrl(thumbnailUrl);
    if (!dataUrl) {
      safetyCache.set(cacheKey, false);
      return false;
    }
    const model = openaiObserveModel();
    const completion = await openai.chat.completions.create({
      model,
      ...openaiChatSampling(model, { temperature: 0 }),
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: [
                "You are screening a stream clip thumbnail before it can be posted.",
                "Mark unsafe if the image shows nudity, sexual content, lingerie, bikini or thirst-trap posing, cleavage-focused framing, or softcore porn.",
                "Gameplay, sports, talking-head streams, and ordinary clothed people are safe.",
                'Return JSON: { "unsafe": boolean }',
              ].join(" "),
            },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
    });
    const raw = completion.choices[0]?.message?.content ?? "{}";
    const parsed = JSON.parse(raw) as { unsafe?: boolean };
    const safe = parsed.unsafe !== true;
    safetyCache.set(cacheKey, safe);
    return safe;
  } catch (err) {
    console.warn(
      "[original-posts] clip safety check failed",
      clip.clipId,
      err instanceof Error ? err.message : err,
    );
    safetyCache.set(cacheKey, false);
    return false;
  }
}

export async function listTopClipsForPropose(limit = 16): Promise<{
  clips: TopClip[];
  error?: string;
}> {
  const errors: string[] = [];
  const clips: TopClip[] = [];

  try {
    const { listTopTwitchClips } = await import("@clipsey/platforms");
    const twitch = await listTopTwitchClips({ limit });
    clips.push(...twitch.map((clip) => ({ ...clip, platform: "twitch" as const })));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[original-posts] twitch clip list failed", message);
    errors.push(message);
  }

  try {
    const kick = await listKickClipsFromWorker(limit);
    clips.push(...kick);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[original-posts] kick clip list failed", message);
    errors.push(message);
  }

  clips.sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
  return {
    clips: clips.slice(0, Math.max(limit, 24)),
    error: errors.length ? errors.join(" · ") : undefined,
  };
}

async function draftOriginalCopy(opts: {
  ownedHandle: string;
  brief: MentorBriefJson | null;
  particles: Array<{
    kind: string;
    text: string | null;
    mentorHandle: string;
    whyTag: string | null;
  }>;
  clip?: TopClip;
  recentDrafts?: string[];
  temperature?: number;
  emojiRetry?: boolean;
  factCheck?: ReturnType<typeof factCheckForPrompt>;
}) {
  const openai = openaiClient();
  if (!openai || !llmConfigured()) return null;
  const model = openaiDraftModel();
  const completion = await openai.chat.completions.create({
    model,
    ...openaiChatSampling(model, { temperature: opts.temperature ?? 0.7 }),
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content: [
          "You write original X posts for a creator account.",
          `Owned handle: @${opts.ownedHandle}.`,
          "knowledgeParticles teach HOW to sound. Do not copy a mentor post.",
          "Follow persona profile, cadence, kind mix, voice traits, tone, and content mix.",
          "draftText must sound like a real person: casual, punchy, no corporate polish.",
          "Never use em dashes, en dashes, or ' - '/' -- ' as separators.",
          "Never call yourself a mentor. Never invent fake news.",
          "factCheck is a helper note from a web search. It does not decide the joke, voice, or angle.",
          "Use it to avoid stating a contradicted or unclear claim as fact, and to get a named person right.",
          "Do not write a fact-check, news recap, or citation. If the check is missing or thin, draft from the clip and persona as usual.",
          "Do not repeat or lightly rephrase recentDrafts. Pick a new joke, observation, or angle.",
          draftEmojiGuidance(opts.recentDrafts ?? []),
          ...(opts.emojiRetry
            ? [
                "The previous draftText had zero emoji. This retry must include exactly one fitting emoji in draftText.",
              ]
            : []),
          opts.clip
            ? [
                "This post will have the attached stream clip as video. Write a caption/reaction that fits the clip.",
                "Do not paste the clip title verbatim. Do not say 'watch this clip' in a generic way. Do not claim the owned account streamed it.",
                usableStreamerName(opts.clip.channel)
                  ? `Mention the streamer by name in draftText: ${usableStreamerName(opts.clip.channel)}. Use that name naturally. Do not invent a different streamer. Do not @ them unless that exact X handle is given.`
                  : "No streamer name is available for this clip, so do not invent one.",
              ].join(" ")
            : "This is a text-only post. Do not mention a video, clip, or attached media.",
          'Return JSON: { draftText, rationale, confidence }',
          "draftText max 260 characters. confidence is 0-1.",
        ].join(" "),
      },
      {
        role: "user",
        content: JSON.stringify({
          persona: briefForPrompt(opts.brief),
          emojiStyle: draftEmojiGuidance(opts.recentDrafts ?? []),
          clip: opts.clip
            ? {
                streamerName: usableStreamerName(opts.clip.channel) || null,
                channel: opts.clip.channel,
                title: opts.clip.title,
                game: opts.clip.game,
                views: opts.clip.views,
                durationSeconds: opts.clip.durationSeconds,
              }
            : null,
          recentDrafts: (opts.recentDrafts ?? []).slice(0, 8),
          factCheck: opts.factCheck ?? null,
          knowledgeParticles: opts.particles.slice(0, 10).map((p) => ({
            mentor: p.mentorHandle,
            kind: p.kind,
            whyTag: p.whyTag,
            text: (p.text ?? "").slice(0, 240),
          })),
        }),
      },
    ],
  });

  const raw = completion.choices[0]?.message?.content ?? "{}";
  let parsed: { draftText?: string; rationale?: string; confidence?: number } = {};
  try {
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    return null;
  }
  const draftText = parsed.draftText?.trim()
    ? stripAiDashes(parsed.draftText).slice(0, 280)
    : "";
  if (!draftText) return null;
  if (opts.clip && captionTooSimilarToSource(draftText, opts.clip.title)) {
    return null;
  }
  if (opts.clip && !captionMentionsStreamer(draftText, opts.clip.channel)) {
    return null;
  }
  return {
    draftText,
    rationale: parsed.rationale?.trim()?.slice(0, 800) || null,
    confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.55))),
  };
}

export async function buildOriginalPostDrafts(opts: {
  ownedAccountId: string;
  ownedHandle: string;
  skipTextPost?: boolean;
  skipClipPost?: boolean;
  recentDrafts?: string[];
}): Promise<{
  drafts: Array<{
    draftText: string;
    rationale: string | null;
    confidence: number;
    usedEventIds: string[];
    contextJson: MentorActionContext;
  }>;
  clipError?: string;
  clipCount: number;
}> {
  const drafts: Array<{
    draftText: string;
    rationale: string | null;
    confidence: number;
    usedEventIds: string[];
    contextJson: MentorActionContext;
  }> = [];

  const recentDrafts = (opts.recentDrafts ?? []).map((d) => d.trim()).filter(Boolean);

  if (!opts.skipTextPost) {
    const textCtx = await retrieveMentorContext({
      ownedAccountId: opts.ownedAccountId,
      query: "original text post joke observation gaming streamer reaction",
      limit: 12,
      kinds: ["post"],
    });

    let textCopy = await draftOriginalCopy({
      ownedHandle: opts.ownedHandle,
      brief: textCtx.brief,
      particles: textCtx.particles,
      recentDrafts,
    });
    if (
      !textCopy ||
      draftRepeatsRecent(textCopy.draftText, recentDrafts) ||
      draftMissesRequiredEmoji(textCopy.draftText, recentDrafts)
    ) {
      const retry = await draftOriginalCopy({
        ownedHandle: opts.ownedHandle,
        brief: textCtx.brief,
        particles: textCtx.particles,
        recentDrafts,
        temperature: 0.9,
        emojiRetry: Boolean(
          textCopy && draftMissesRequiredEmoji(textCopy.draftText, recentDrafts),
        ),
      });
      if (retry) textCopy = retry;
    }
    if (textCopy && !draftRepeatsRecent(textCopy.draftText, recentDrafts)) {
      recentDrafts.unshift(textCopy.draftText);
      drafts.push({
        draftText: textCopy.draftText,
        rationale: textCopy.rationale || "KB-voiced original text post",
        confidence: textCopy.confidence,
        usedEventIds: textCtx.particles.slice(0, 8).map((p) => p.id),
        contextJson: {
          source: "kb",
          needsMedia: false,
          opportunityQuery: "original text post",
        },
      });
    }
  }

  if (opts.skipClipPost) {
    return { drafts, clipCount: 0 };
  }

  const listed = await listTopClipsForPropose(18);
  const used = await usedClipIds(opts.ownedAccountId);
  let clip: TopClip | undefined;
  for (const candidate of listed.clips) {
    if (
      !candidate.clipId ||
      used.has(candidate.clipId) ||
      !(candidate.language ?? "").toLowerCase().startsWith("en") ||
      clipTextUnsafe(candidate) ||
      (candidate.durationSeconds != null && candidate.durationSeconds > 140)
    ) {
      continue;
    }
    if (!(await clipThumbnailSafe(candidate))) {
      console.warn(
        `[original-posts] skipped unsafe clip ${candidate.platform} ${candidate.channel} ${candidate.title}`,
      );
      continue;
    }
    clip = candidate;
    break;
  }

  if (clip) {
    const [clipCtx, clipChecks] = await Promise.all([
      retrieveMentorContext({
        ownedAccountId: opts.ownedAccountId,
        query: [clip.channel, clip.game, clip.title, "clip reaction caption"]
          .filter(Boolean)
          .join(" "),
        limit: 12,
      }),
      factCheckSources([
        {
          id: clip.clipId,
          author: clip.channel,
          text: [clip.channel, clip.title, clip.game].filter(Boolean).join(" · "),
          extra: `${clip.platform} clip`,
        },
      ]),
    ]);
    const clipFactCheck = clipChecks[0];
    let clipCopy = await draftOriginalCopy({
      ownedHandle: opts.ownedHandle,
      brief: clipCtx.brief,
      particles: clipCtx.particles,
      clip,
      recentDrafts,
      factCheck: factCheckForPrompt(clipFactCheck),
    });
    if (
      !clipCopy ||
      draftRepeatsRecent(clipCopy.draftText, recentDrafts) ||
      draftMissesRequiredEmoji(clipCopy.draftText, recentDrafts)
    ) {
      const retry = await draftOriginalCopy({
        ownedHandle: opts.ownedHandle,
        brief: clipCtx.brief,
        particles: clipCtx.particles,
        clip,
        recentDrafts,
        temperature: 0.9,
        emojiRetry: Boolean(
          clipCopy && draftMissesRequiredEmoji(clipCopy.draftText, recentDrafts),
        ),
        factCheck: factCheckForPrompt(clipFactCheck),
      });
      if (retry) clipCopy = retry;
    }
    if (clipCopy && draftRepeatsRecent(clipCopy.draftText, recentDrafts)) {
      clipCopy = null;
    }
    if (clipCopy) {
      drafts.push({
        draftText: clipCopy.draftText,
        rationale:
          clipCopy.rationale ||
          `Top ${clip.platform === "kick" ? "Kick" : "Twitch"} clip from ${clip.channel}: ${clip.title}`.slice(
            0,
            800,
          ),
        confidence: clipCopy.confidence,
        usedEventIds: clipCtx.particles.slice(0, 8).map((p) => p.id),
        contextJson: {
          source: clip.platform,
          needsMedia: true,
          mediaSourceUrl: clip.clipUrl,
          clipId: clip.clipId,
          clipTitle: clip.title,
          clipChannel: clip.channel,
          clipViews: clip.views ?? undefined,
          clipDurationSeconds: clip.durationSeconds ?? undefined,
          clipRank: clip.rank,
          opportunityQuery: `${clip.platform} clip ${clip.channel} ${clip.title}`.slice(0, 500),
          factCheck: factCheckSummary(clipFactCheck) || undefined,
        },
      });
    }
  }

  return {
    drafts,
    clipError: listed.error,
    clipCount: listed.clips.length,
  };
}
