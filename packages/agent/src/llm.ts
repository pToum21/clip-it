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
    const completion = await openai.chat.completions.create({
      model,
      temperature: 0.8,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: [
            "You write short-form social captions for a gaming clip page.",
            "Return JSON only: {\"caption\":\"...\",\"hook\":\"...\"}.",
            "caption: 1-2 punchy lines, no hashtag spam (0-3 max), no emojis unless the voice implies them.",
            "hook: ≤8 words that could overlay the first 3 seconds.",
            "Rewrite aggressively — never paste or lightly paraphrase the source title.",
            "Do not mention being an AI. Do not invent game facts not implied by the title.",
            `Voice: ${input.identity.captionVoice}`,
            `Account: ${input.identity.displayName}`,
            `Platform: ${input.platform}`,
          ].join("\n"),
        },
        {
          role: "user",
          content: [
            `Source title: ${input.title}`,
            `Source handle: ${input.sourceHandle ?? "unknown"}`,
            `Original engagement: ${views}, ${likes}`,
            `Active pattern hypotheses:`,
            `- ${patterns}`,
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
      model: completion.model || model,
    };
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
