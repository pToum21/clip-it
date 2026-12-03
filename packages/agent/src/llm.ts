import OpenAI from "openai";
import type { IdentityPack, Platform } from "@clipsey/shared";

export function llmConfigured() {
  return Boolean(process.env.OPENAI_API_KEY?.trim());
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

/** True when caption is basically the source title (or a tiny edit). */
export function captionTooSimilarToSource(caption: string, sourceTitle: string) {
  const a = normalizeCopy(caption);
  const b = normalizeCopy(sourceTitle);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;

  const aTokens = new Set(a.split(" ").filter((t) => t.length > 2));
  const bTokens = new Set(b.split(" ").filter((t) => t.length > 2));
  if (aTokens.size === 0 || bTokens.size === 0) return false;
  let overlap = 0;
  for (const t of aTokens) if (bTokens.has(t)) overlap += 1;
  const ratio = overlap / Math.min(aTokens.size, bTokens.size);
  return ratio >= 0.72;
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
  stricter?: boolean;
}): Promise<ClipCopyResult | null> {
  const system = [
    "You write short-form social captions for a gaming clip page.",
    'Return JSON only: {"caption":"...","hook":"..."}.',
    "caption: 1-2 punchy lines for the post body, no hashtag spam (0-3 max).",
    "hook: ≤8 words that could overlay the first 3 seconds.",
    "CRITICAL: invent a fresh angle. Never paste, mirror, or lightly paraphrase the source title.",
    "Change structure and wording so a viewer would not recognize it as the same sentence.",
    "Do not mention being an AI. Do not invent game facts not implied by the title.",
    input.stricter
      ? "Your previous draft was too close to the source. Rewrite from scratch with different verbs, order, and hook."
      : "",
    `Voice: ${input.identity.captionVoice}`,
    `Account: ${input.identity.displayName}`,
    `Platform: ${input.platform}`,
  ]
    .filter(Boolean)
    .join("\n");

  const completion = await input.openai.chat.completions.create({
    model: input.model,
    temperature: input.stricter ? 1.0 : 0.95,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content: [
          `Source title (do NOT copy): ${input.title}`,
          `Source handle: ${input.sourceHandle ?? "unknown"}`,
          `Original engagement: ${input.views}, ${input.likes}`,
          `Active pattern hypotheses:`,
          `- ${input.patterns}`,
        ].join("\n"),
      },
    ],
  });

  const raw = completion.choices[0]?.message?.content?.trim();
  if (!raw) return null;

  const parsed = JSON.parse(raw) as { caption?: unknown; hook?: unknown };
  const caption =
    typeof parsed.caption === "string" && parsed.caption.trim()
      ? parsed.caption.trim()
      : null;
  const hook =
    typeof parsed.hook === "string" && parsed.hook.trim()
      ? parsed.hook.trim()
      : null;

  if (!caption) return null;
  return {
    caption,
    hook: hook ?? caption.split(/\s+/).slice(0, 6).join(" "),
    model: completion.model || input.model,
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
  engagement?: {
    viewCount?: number;
    likeCount?: number;
  };
}): Promise<ClipCopyResult | null> {
  const openai = client();
  if (!openai) return null;

  const model = process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini";
  const patterns =
    (input.patterns ?? []).filter(Boolean).slice(0, 5).join("\n- ") || "none yet";
  const views =
    typeof input.engagement?.viewCount === "number"
      ? `${input.engagement.viewCount} views`
      : "unknown views";
  const likes =
    typeof input.engagement?.likeCount === "number"
      ? `${input.engagement.likeCount} likes`
      : "unknown likes";

  try {
    let copy = await requestClipCopy({
      openai,
      model,
      title: input.title,
      sourceHandle: input.sourceHandle,
      platform: input.platform,
      identity: input.identity,
      patterns,
      views,
      likes,
    });
    if (!copy) return null;

    if (captionTooSimilarToSource(copy.caption, input.title)) {
      console.warn(
        "[clipsey-llm] caption too similar to source — retrying stricter rewrite",
      );
      const retry = await requestClipCopy({
        openai,
        model,
        title: input.title,
        sourceHandle: input.sourceHandle,
        platform: input.platform,
        identity: input.identity,
        patterns,
        views,
        likes,
        stricter: true,
      });
      if (retry && !captionTooSimilarToSource(retry.caption, input.title)) {
        return retry;
      }
      // Still too close — refuse so we don't ship OG text as "drafted".
      console.warn("[clipsey-llm] caption still too similar after retry — discarding");
      return null;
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

  const model = process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini";
  try {
    const completion = await openai.chat.completions.create({
      model,
      temperature: 0.4,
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
