import OpenAI from "openai";
import { llmConfigured, openaiObserveModel } from "./llm";

export type FactCheckStatus = "supported" | "contradicted" | "unclear";

export type FactCheckNote = {
  id: string;
  people: Array<{ name: string; who: string; note?: string }>;
  claims: Array<{ claim: string; status: FactCheckStatus; note: string }>;
  writerNote: string;
};

export type FactCheckSource = {
  id: string;
  author?: string | null;
  text: string;
  extra?: string | null;
};

const FACT_CHECK_TIMEOUT_MS = 45_000;
const FACT_CHECK_BATCH = 4;

const FACT_CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["checks"],
  properties: {
    checks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "people", "claims", "writerNote"],
        properties: {
          id: { type: "string" },
          people: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name", "who", "note"],
              properties: {
                name: { type: "string" },
                who: { type: "string" },
                note: { type: "string" },
              },
            },
          },
          claims: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["claim", "status", "note"],
              properties: {
                claim: { type: "string" },
                status: { type: "string", enum: ["supported", "contradicted", "unclear"] },
                note: { type: "string" },
              },
            },
          },
          writerNote: { type: "string" },
        },
      },
    },
  },
} as const;

function openaiClient() {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  return new OpenAI({ apiKey: key });
}

function extractJsonObject(text: string) {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");
  const start = trimmed.indexOf("{");
  if (start < 0) throw new Error("fact-check returned no JSON");
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return JSON.parse(trimmed.slice(start, i + 1)) as { checks?: unknown };
    }
  }
  throw new Error("fact-check JSON was incomplete");
}

function normalizeStatus(value: unknown): FactCheckStatus {
  const raw = String(value ?? "")
    .trim()
    .toLowerCase();
  if (raw === "supported" || raw === "true" || raw === "confirmed") return "supported";
  if (raw === "contradicted" || raw === "false" || raw === "incorrect") return "contradicted";
  return "unclear";
}

function cleanNote(value: unknown, max: number) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .trim()
    .slice(0, max);
}

function normalizeCheck(raw: unknown, fallbackId: string): FactCheckNote | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as {
    id?: unknown;
    people?: unknown;
    claims?: unknown;
    writerNote?: unknown;
  };
  const people = Array.isArray(row.people)
    ? row.people
        .map((person) => {
          if (!person || typeof person !== "object") return null;
          const item = person as { name?: unknown; who?: unknown; note?: unknown };
          const name = cleanNote(item.name, 80);
          const who = cleanNote(item.who, 180);
          if (!name && !who) return null;
          return {
            name: name || "unknown",
            who,
            note: cleanNote(item.note, 180) || undefined,
          };
        })
        .filter((person): person is NonNullable<typeof person> => Boolean(person))
        .slice(0, 4)
    : [];
  const claims = Array.isArray(row.claims)
    ? row.claims
        .map((claim) => {
          if (!claim || typeof claim !== "object") return null;
          const item = claim as { claim?: unknown; status?: unknown; note?: unknown };
          const text = cleanNote(item.claim, 180);
          if (!text) return null;
          return {
            claim: text,
            status: normalizeStatus(item.status),
            note: cleanNote(item.note, 220),
          };
        })
        .filter((claim): claim is NonNullable<typeof claim> => Boolean(claim))
        .slice(0, 4)
    : [];
  const writerNote =
    cleanNote(row.writerNote, 280) ||
    claims
      .filter((claim) => claim.status !== "supported")
      .map((claim) => claim.note || claim.claim)
      .filter(Boolean)
      .slice(0, 2)
      .join(" ");
  if (!people.length && !claims.length && !writerNote) return null;
  return {
    id: cleanNote(row.id, 80) || fallbackId,
    people,
    claims,
    writerNote,
  };
}

export function factCheckForPrompt(note: FactCheckNote | undefined) {
  if (!note) return null;
  return {
    people: note.people,
    claims: note.claims,
    writerNote: note.writerNote,
  };
}

export function factCheckSummary(note: FactCheckNote | undefined) {
  if (!note) return "";
  if (note.writerNote) return note.writerNote;
  const contradicted = note.claims.find((claim) => claim.status === "contradicted");
  if (contradicted) return contradicted.note || contradicted.claim;
  const person = note.people[0];
  if (person?.who) return `${person.name}: ${person.who}`;
  return "";
}

async function factCheckBatch(
  openai: OpenAI,
  sources: Array<{ id: string; author: string | null; text: string; extra: string | null }>,
  signal: AbortSignal,
): Promise<FactCheckNote[]> {
  const response = await openai.responses.create(
    {
      model: openaiObserveModel(),
      tools: [{ type: "web_search", search_context_size: "low" }],
      text: {
        format: {
          type: "json_schema",
          name: "fact_checks",
          strict: true,
          schema: FACT_CHECK_SCHEMA,
        },
      },
      input: [
        {
          role: "system",
          content: [
            "You fact-check source posts for a social writer.",
            "Search the web for the people named or clearly referred to, and for concrete claims.",
            "Return JSON only: { checks: [{ id, people: [{ name, who, note }], claims: [{ claim, status, note }], writerNote }] }",
            "Use the source id exactly.",
            "status must be supported, contradicted, or unclear.",
            "who is a short identification, not a biography.",
            "writerNote is one or two sentences the writer can use as a caution.",
            "Do not include URLs, markdown, or citations in any field.",
            "If a person is private or search finds nothing reliable, say so and mark claims unclear.",
            "Do not write the social post.",
          ].join(" "),
        },
        {
          role: "user",
          content: JSON.stringify({ sources }),
        },
      ],
    },
    { signal },
  );
  const parsed = extractJsonObject(response.output_text ?? "{}");
  const rows = Array.isArray(parsed.checks) ? parsed.checks : [];
  const byId = new Map<string, FactCheckNote>();
  for (const [index, row] of rows.entries()) {
    const note = normalizeCheck(row, sources[index]?.id ?? "");
    if (note) byId.set(note.id, note);
  }
  return sources
    .map((source) => byId.get(source.id))
    .filter((note): note is FactCheckNote => Boolean(note));
}

/** Web-search fact check for people and claims in source posts. Does not write copy. */
export async function factCheckSources(sources: FactCheckSource[]): Promise<FactCheckNote[]> {
  const usable = sources
    .map((source) => ({
      id: source.id.trim(),
      author: source.author?.trim() || null,
      text: source.text.trim().slice(0, 400),
      extra: source.extra?.trim().slice(0, 240) || null,
    }))
    .filter((source) => source.id && source.text)
    .slice(0, 12);
  if (!usable.length || !llmConfigured()) return [];

  const openai = openaiClient();
  if (!openai) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FACT_CHECK_TIMEOUT_MS);
  try {
    const batches: Array<typeof usable> = [];
    for (let i = 0; i < usable.length; i += FACT_CHECK_BATCH) {
      batches.push(usable.slice(i, i + FACT_CHECK_BATCH));
    }
    const settled = await Promise.all(
      batches.map(async (batch) => {
        try {
          return await factCheckBatch(openai, batch, controller.signal);
        } catch (err) {
          console.warn(
            "[fact-check] batch skipped",
            err instanceof Error ? err.message : err,
          );
          return [] as FactCheckNote[];
        }
      }),
    );
    const byId = new Map(settled.flat().map((note) => [note.id, note]));
    return usable
      .map((source) => byId.get(source.id))
      .filter((note): note is FactCheckNote => Boolean(note));
  } catch (err) {
    console.warn(
      "[fact-check] skipped",
      err instanceof Error ? err.message : err,
    );
    return [];
  } finally {
    clearTimeout(timer);
  }
}
