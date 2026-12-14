import { and, desc, eq } from "drizzle-orm";
import type { BrandBrief } from "@clipsey/shared";
import {
  agentEvents,
  decisionCases,
  getDb,
  ownedAccounts,
  patternCards,
} from "@clipsey/db";
import { llmConfigured, openaiChatSampling, openaiObserveModel } from "./llm";
import OpenAI from "openai";

function mergeUniqueStrings(preferred: string[] | undefined, retained: string[] | undefined, max: number) {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...(preferred ?? []), ...(retained ?? [])]) {
    const value = String(raw ?? "").trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Weekly-ish reflection: read recent decision cases → update BrandBrief + pattern hypotheses.
 */
export async function reflectBrandBrief(ownedAccountId: string) {
  if (!llmConfigured()) {
    return { ok: false as const, error: "OPENAI_API_KEY missing" };
  }

  const db = getDb();
  const [owned] = await db
    .select()
    .from(ownedAccounts)
    .where(eq(ownedAccounts.id, ownedAccountId))
    .limit(1);
  if (!owned) return { ok: false as const, error: "owned account not found" };

  const cases = await db
    .select()
    .from(decisionCases)
    .where(eq(decisionCases.ownedAccountId, ownedAccountId))
    .orderBy(desc(decisionCases.updatedAt))
    .limit(40);

  if (cases.length < 5) {
    return {
      ok: false as const,
      error: `need ≥5 decision cases (have ${cases.length})`,
    };
  }

  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY!.trim() });
  const model = openaiObserveModel();
  const existing = owned.identityPack.brandBrief;

  const completion = await openai.chat.completions.create({
    model,
    ...openaiChatSampling(model, { temperature: 0.4 }),
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content: [
          "You maintain Clipsey's brand brain for one owned social account.",
          "This is an incremental update: keep useful existing brief fields, refine them, and ADD newly evidenced items.",
          "Only remove or reverse a prior item when recent cases clearly contradict it. Do not wipe and rewrite from scratch.",
          'Return JSON: {"brief":{"audience":"...","doList":["..."],"dontList":["..."],"topics":["..."],"ctaStyle":"...","bannedPhrases":["..."],"summary":"..."},"hypotheses":["...","...","..."]}',
          "brief fields should be short and actionable. hypotheses: 3-5 testable clip patterns (retain still-valid older ones).",
          "Prefer evidence from winners and rejects in the cases. Do not invent games not present.",
        ].join("\n"),
      },
      {
        role: "user",
        content: [
          `Account: ${owned.handle} (${owned.platform})`,
          `Voice: ${owned.identityPack.captionVoice}`,
          `Existing brief: ${JSON.stringify(existing ?? {})}`,
          "Recent cases:",
          ...cases.slice(0, 30).map((c, i) => `${i + 1}. ${JSON.stringify(c.caseJson)}`),
        ].join("\n"),
      },
    ],
  });

  const raw = completion.choices[0]?.message?.content?.trim();
  if (!raw) return { ok: false as const, error: "empty model response" };

  const parsed = JSON.parse(raw) as {
    brief?: BrandBrief;
    hypotheses?: string[];
  };

  const brief: BrandBrief = {
    audience: parsed.brief?.audience?.trim() || existing?.audience,
    doList: mergeUniqueStrings(parsed.brief?.doList, existing?.doList, 8),
    dontList: mergeUniqueStrings(parsed.brief?.dontList, existing?.dontList, 8),
    topics: mergeUniqueStrings(parsed.brief?.topics, existing?.topics, 10),
    ctaStyle: parsed.brief?.ctaStyle?.trim() || existing?.ctaStyle,
    bannedPhrases: mergeUniqueStrings(parsed.brief?.bannedPhrases, existing?.bannedPhrases, 10),
    summary: parsed.brief?.summary?.trim() || existing?.summary,
    updatedAt: new Date().toISOString(),
  };

  await db
    .update(ownedAccounts)
    .set({
      identityPack: { ...owned.identityPack, brandBrief: brief },
      updatedAt: new Date(),
    })
    .where(eq(ownedAccounts.id, ownedAccountId));

  const hyps = (parsed.hypotheses ?? [])
    .map((h) => (typeof h === "string" ? h.trim() : ""))
    .filter(Boolean)
    .slice(0, 5);

  for (const hypothesis of hyps) {
    const [dup] = await db
      .select()
      .from(patternCards)
      .where(
        and(
          eq(patternCards.status, "active"),
          eq(patternCards.hypothesis, hypothesis),
        ),
      )
      .limit(1);
    if (dup) continue;
    await db.insert(patternCards).values({
      ownedAccountId,
      hypothesis,
      confidence: 0.35,
      scope: "owned",
      status: "active",
      track: "B",
    });
  }

  await db.insert(agentEvents).values({
    ownedAccountId,
    kind: "brand",
    message: `brand brief refreshed — ${hyps.length} hypotheses (${brief.summary?.slice(0, 80) ?? "ok"})`,
  });

  return { ok: true as const, brief, hypotheses: hyps };
}

/** Reflect all active owned accounts that have enough cases (best-effort). */
export async function reflectAllBrandBriefs() {
  const db = getDb();
  const accounts = await db.select({ id: ownedAccounts.id }).from(ownedAccounts);
  const results = [];
  for (const a of accounts) {
    try {
      results.push({ ownedAccountId: a.id, ...(await reflectBrandBrief(a.id)) });
    } catch (err) {
      results.push({
        ownedAccountId: a.id,
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return results;
}
