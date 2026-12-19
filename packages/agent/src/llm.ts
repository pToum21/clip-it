import OpenAI from "openai";
import type { IdentityPack, Platform } from "@clipsey/shared";

export function llmConfigured() {
  return Boolean(process.env.OPENAI_API_KEY?.trim());
}

/**
 * Cheap / high-volume model: observe labels, brief refresh, taste reflection.
 * Env: OPENAI_MODEL (default gpt-6-luna).
 */
export function openaiObserveModel() {
  return process.env.OPENAI_MODEL?.trim() || "gpt-6-luna";
}

/**
 * Writing / engagement model: propose drafts, clip captions, voice-heavy copy.
 * Env: OPENAI_DRAFT_MODEL → else OPENAI_MODEL → else gpt-6.1-terra.
 */
export function openaiDraftModel() {
  return (
    process.env.OPENAI_DRAFT_MODEL?.trim() ||
    process.env.OPENAI_MODEL?.trim() ||
    "gpt-6.1-terra"
  );
}

/**
 * GPT-6+ (Terra/Luna/Sol/…) reject non-default `temperature` unless
 * `reasoning_effort` is explicitly `"none"`. Older chat models take temperature alone.
 */
export function openaiChatSampling(
  model: string,
  opts?: { temperature?: number },
): { temperature?: number; reasoning_effort?: "none" } {
  const temperature = opts?.temperature;
  const needsNoneEffort = /^gpt-6/i.test(model) || /^gpt-5/i.test(model);
  if (needsNoneEffort) {
    return {
      reasoning_effort: "none",
      ...(typeof temperature === "number" ? { temperature } : {}),
    };
  }
  return typeof temperature === "number" ? { temperature } : {};
}

function client() {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  return new OpenAI({ apiKey: key });
}

export type ClipCopyResult = {
  caption: string;
  hook: string;
  model: string;
  /** Short explanation for Approvals / History UI */
  reason: string;
};

function normalizeCopy(text: string) {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[#@]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when caption is basically a paste / near-duplicate of the source title.
 * Shared names/facts are fine — we only reject near-copies of the original wording.
 */
export function captionTooSimilarToSource(caption: string, sourceTitle: string) {
  const a = normalizeCopy(caption);
  const b = normalizeCopy(sourceTitle);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;

  // Ordered word sequence similarity (catches light paraphrase with same sentence shape)
  const aWords = a.split(" ").filter(Boolean);
  const bWords = b.split(" ").filter(Boolean);
  if (aWords.length < 6 || bWords.length < 6) return false;
  const lenRatio =
    Math.min(aWords.length, bWords.length) / Math.max(aWords.length, bWords.length);
  if (lenRatio < 0.75) return false;

  let matches = 0;
  const window = Math.min(aWords.length, bWords.length);
  for (let i = 0; i < window; i++) {
    if (aWords[i] === bWords[i]) matches += 1;
  }
  return matches / window >= 0.78;
}

/**
 * Strip AI-looking dash separators (em/en dash, " - ", " -- ").
 * Keeps normal hyphenated words like "high-energy".
 */
export function stripAiDashes(text: string) {
  return text
    .replace(/\u2014|\u2013/g, ",") // em/en dash → comma
    .replace(/\s+--+\s+/g, ". ")
    .replace(/\s+-\s+/g, ", ")
    .replace(/,{2,}/g, ",")
    .replace(/\.\s*\./g, ".")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/ {2,}/g, " ")
    .trim();
}

const DRAFT_EMOJI_RE = /\p{Extended_Pictographic}/u;
const DRAFT_EMOJI_TARGET_RATE = 0.3;
const DRAFT_EMOJI_WINDOW = 8;
const DRAFT_EMOJI_DRY_STREAK = 3;

export function draftHasEmoji(text: string) {
  return DRAFT_EMOJI_RE.test(text);
}

function recentDraftWindow(recentDrafts: string[], size: number) {
  return recentDrafts.map((d) => d.trim()).filter(Boolean).slice(0, size);
}

export function recentDraftEmojiRate(recentDrafts: string[]) {
  const window = recentDraftWindow(recentDrafts, DRAFT_EMOJI_WINDOW);
  if (!window.length) return 0;
  return window.filter((draft) => draftHasEmoji(draft)).length / window.length;
}

function recentDraftsHaveDryEmojiStreak(recentDrafts: string[]) {
  const latest = recentDraftWindow(recentDrafts, DRAFT_EMOJI_DRY_STREAK);
  return latest.length >= DRAFT_EMOJI_DRY_STREAK && latest.every((draft) => !draftHasEmoji(draft));
}

export function draftNeedsEmoji(recentDrafts: string[]) {
  return (
    recentDraftEmojiRate(recentDrafts) < DRAFT_EMOJI_TARGET_RATE ||
    recentDraftsHaveDryEmojiStreak(recentDrafts)
  );
}

export function draftsMissRequiredEmoji(drafts: string[], recentDrafts: string[]) {
  if (!draftNeedsEmoji(recentDrafts)) return false;
  return !drafts.some((draft) => draftHasEmoji(draft));
}

/** Tell the writer whether this draft should include an emoji. Does not rewrite copy. */
export function draftEmojiGuidance(recentDrafts: string[], draftCount = 1) {
  const rate = recentDraftEmojiRate(recentDrafts);
  const pct = Math.round(rate * 100);
  const underTarget = rate < DRAFT_EMOJI_TARGET_RATE;
  const dryStreak = recentDraftsHaveDryEmojiStreak(recentDrafts);
  const needEmoji = underTarget || dryStreak;
  const why = underTarget
    ? `recent drafts used emoji ${pct}% of the time, under the 30% house style`
    : `the last ${DRAFT_EMOJI_DRY_STREAK} drafts had no emoji`;
  if (draftCount > 1) {
    return needEmoji
      ? `REQUIRED emoji: ${why}. Put exactly one fitting emoji on one of these draftText values, written into the line so it still sounds natural. The other drafts should have no emoji. Do not return this response with zero emoji.`
      : `House style: emoji on about 30% of posts. Recent drafts used emoji ${pct}% of the time. Do not add emoji in this response.`;
  }
  return needEmoji
    ? `REQUIRED emoji: ${why}. Put exactly one fitting emoji in this draftText, written into the line so it still sounds natural. Do not return draftText with zero emoji.`
    : `House style: emoji on about 30% of posts. Recent drafts used emoji ${pct}% of the time. Do not add an emoji to this draftText.`;
}

function scrubCaption(text: string) {
  return stripAiDashes(
    text
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/ {2,}/g, " ")
      .trim(),
  );
}

async function requestClipCopy(input: {
  openai: OpenAI;
  model: string;
  title: string;
  sourceHandle?: string;
  platform: Platform | string;
  identity: IdentityPack;
  patterns: string;
  views: string;
  likes: string;
  examples: string;
  avoidCaption?: string;
  stricter?: boolean;
}): Promise<ClipCopyResult | null> {
  const brief = input.identity.brandBrief;
  const system = [
    "You rewrite gaming-clip source captions for a clip page that reposts them.",
    'Return JSON only: {"caption":"...","hook":"...","reason":"..."}.',
    "JOB: take the ORIGINAL caption/title and rewrite it in different words — same story, same facts, same who/what/why.",
    "Keep proper nouns (streamers, games, platforms) accurate. Do not invent new plot points or drop the core detail.",
    "caption: 1-2 sentences, natural post copy. Prefer concrete detail over hype.",
    "hook: ≤8 words that could overlay the first 3 seconds (still grounded in the same story).",
    "reason: 1 short sentence explaining why this rewrite fits the account (cite a pattern or brand rule if useful).",
    "Banned: emoji spam, 'energy/vibe/only true X get this', vague hype, hashtag dumps (0-2 hashtags max).",
    "Do not paste the original verbatim. Change sentence structure and wording, but stay faithful to the meaning.",
    "When style examples are provided, match their tone and density, not their topics.",
    "Never use em dashes, en dashes, or ' - '/' -- ' as sentence separators (reads as AI). Use commas, periods, or new sentences.",
    "Do not mention being an AI.",
    input.stricter
      ? "Previous draft was too close to the original wording. Keep the same facts, but re-order the sentence and swap verbs/phrasing."
      : "",
    input.avoidCaption
      ? "Do not reuse the avoided draft below — produce a different rewrite of the ORIGINAL, still faithful to its facts."
      : "",
    `Voice: ${input.identity.captionVoice}`,
    `Account: ${input.identity.displayName}`,
    `Platform: ${input.platform}`,
    brief?.summary ? `Brand summary: ${brief.summary}` : "",
    brief?.dontList?.length ? `Don't: ${brief.dontList.join("; ")}` : "",
    brief?.bannedPhrases?.length ? `Banned phrases: ${brief.bannedPhrases.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const completion = await input.openai.chat.completions.create({
    model: input.model,
    ...openaiChatSampling(input.model, {
      temperature: input.stricter ? 0.85 : 0.7,
    }),
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content: [
          `ORIGINAL caption/title to rewrite:`,
          input.title,
          "",
          `Source handle: ${input.sourceHandle ?? "unknown"}`,
          `Original engagement: ${input.views}, ${input.likes}`,
          input.examples !== "none yet"
            ? `Recent captions this account liked (match style):\n${input.examples}`
            : "",
          input.avoidCaption
            ? `Avoid repeating this draft:\n${input.avoidCaption}`
            : "",
          `Active pattern hypotheses:`,
          `- ${input.patterns}`,
        ]
          .filter(Boolean)
          .join("\n"),
      },
    ],
  });

  const raw = completion.choices[0]?.message?.content?.trim();
  if (!raw) return null;

  const parsed = JSON.parse(raw) as { caption?: unknown; hook?: unknown; reason?: unknown };
  const caption =
    typeof parsed.caption === "string" && parsed.caption.trim()
      ? scrubCaption(parsed.caption)
      : null;
  const hook =
    typeof parsed.hook === "string" && parsed.hook.trim()
      ? scrubCaption(parsed.hook)
      : null;
  const reason =
    typeof parsed.reason === "string" && parsed.reason.trim()
      ? scrubCaption(parsed.reason).slice(0, 220)
      : "Rewrote OG title into account voice while keeping the same story.";

  if (!caption) return null;
  return {
    caption,
    hook: hook || caption.split(/\s+/).slice(0, 6).join(" "),
    model: completion.model || input.model,
    reason,
  };
}

/**
 * Rewrite source title into an owned-account voice caption + short hook.
 * Returns null when OPENAI_API_KEY is missing or the call fails (pipeline falls back).
 */
export async function rewriteClipCopy(input: {
  title: string;
  sourceHandle?: string;
  platform: Platform | string;
  identity: IdentityPack;
  patterns?: string[];
  /** Human-approved / edited captions used as style few-shots. */
  styleExamples?: string[];
  /** Prior draft to avoid when regenerating. */
  avoidCaption?: string;
  engagement?: {
    viewCount?: number;
    likeCount?: number;
  };
}): Promise<ClipCopyResult | null> {
  const openai = client();
  if (!openai) return null;

  const model = openaiDraftModel();
  const patterns =
    (input.patterns ?? []).filter(Boolean).slice(0, 5).join("\n- ") || "none yet";
  const examples =
    (input.styleExamples ?? [])
      .map((c) => c.trim())
      .filter(Boolean)
      .slice(0, 5)
      .map((c, i) => `${i + 1}. ${c}`)
      .join("\n") || "none yet";
  const views =
    typeof input.engagement?.viewCount === "number"
      ? `${input.engagement.viewCount} views`
      : "unknown views";
  const likes =
    typeof input.engagement?.likeCount === "number"
      ? `${input.engagement.likeCount} likes`
      : "unknown likes";

  const base = {
    openai,
    model,
    title: input.title,
    sourceHandle: input.sourceHandle,
    platform: input.platform,
    identity: input.identity,
    patterns,
    examples,
    views,
    likes,
    avoidCaption: input.avoidCaption,
  };

  try {
    let copy = await requestClipCopy(base);
    if (!copy) return null;

    if (captionTooSimilarToSource(copy.caption, input.title)) {
      console.warn(
        "[clipsey-llm] caption too similar to source — retrying stricter rewrite",
      );
      const retry = await requestClipCopy({ ...base, stricter: true });
      if (retry && !captionTooSimilarToSource(retry.caption, input.title)) {
        return retry;
      }
      // Still too close — refuse so we don't ship OG text as "drafted".
      console.warn("[clipsey-llm] caption still too similar after retry — discarding");
      return null;
    }

    if (
      input.avoidCaption &&
      normalizeCopy(copy.caption) === normalizeCopy(input.avoidCaption)
    ) {
      console.warn("[clipsey-llm] caption matched avoided draft — retrying");
      const retry = await requestClipCopy({ ...base, stricter: true });
      if (
        retry &&
        !captionTooSimilarToSource(retry.caption, input.title) &&
        normalizeCopy(retry.caption) !== normalizeCopy(input.avoidCaption)
      ) {
        return retry;
      }
    }

    return copy;
  } catch (err) {
    console.warn("[clipsey-llm] rewriteClipCopy failed:", err);
    return null;
  }
}

/**
 * Optional: turn approve/reject streaks into a fresh pattern hypothesis.
 */
export async function reflectOnTaste(input: {
  recentLabels: Array<{ action: string; label?: string | null }>;
  existingPatterns: string[];
}): Promise<string | null> {
  const openai = client();
  if (!openai) return null;
  if (input.recentLabels.length < 5) return null;

  const model = openaiObserveModel();
  try {
    const completion = await openai.chat.completions.create({
      model,
      ...openaiChatSampling(model, { temperature: 0.4 }),
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            'You are Clipsey\'s learning critic. Propose ONE short testable hypothesis about what clips get approved. JSON: {"hypothesis":"..."}',
        },
        {
          role: "user",
          content: [
            "Existing patterns:",
            ...input.existingPatterns.map((p) => `- ${p}`),
            "",
            "Recent taste:",
            ...input.recentLabels
              .slice(0, 30)
              .map((r) => `- ${r.action}: ${(r.label ?? "").slice(0, 100)}`),
          ].join("\n"),
        },
      ],
    });
    const raw = completion.choices[0]?.message?.content?.trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { hypothesis?: unknown };
    return typeof parsed.hypothesis === "string" ? parsed.hypothesis.trim() : null;
  } catch (err) {
    console.warn("[clipsey-llm] reflectOnTaste failed:", err);
    return null;
  }
}
