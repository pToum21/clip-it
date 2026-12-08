/** Lightweight niche review from handle + recent titles (no LLM key required). */

/** Creator / personality niches — only when the channel is clearly about that person. */
const CREATOR_RULES: Array<{ tag: string; patterns: RegExp[] }> = [
  { tag: "caseoh", patterns: [/caseoh/i, /case\s*oh/i] },
  { tag: "xqc", patterns: [/\bxqc\b/i, /xqcow/i] },
  { tag: "kaicenat", patterns: [/kai\s*cenat/i, /kaicenat/i] },
  { tag: "ishowspeed", patterns: [/ishowspeed/i] },
  { tag: "ninja", patterns: [/\bninja\b/i] },
  { tag: "pokimane", patterns: [/pokimane/i] },
  { tag: "adinross", patterns: [/adin\s*ross/i, /adinross/i] },
  { tag: "amp", patterns: [/any\s*means\s*possible/i, /\bamp\s+crew\b/i] },
  { tag: "yourrage", patterns: [/yourrage/i, /your\s*rage/i] },
  { tag: "plaqueboymax", patterns: [/plaqueboymax/i, /plaque\s*boy\s*max/i] },
  { tag: "lospollos", patterns: [/los\s*pollos/i, /lospollos/i, /#lospollostv/i, /clipslos/i] },
];

const CONTENT_RULES: Array<{ tag: string; patterns: RegExp[] }> = [
  { tag: "gta", patterns: [/\bgta\b/i, /grand theft/i, /\bgta5\b/i, /\bgta6\b/i, /los santos/i, /lospollos/i, /los\s*pollos/i] },
  { tag: "fortnite", patterns: [/fortnite/i, /\bfn\b/i, /battle royale/i] },
  { tag: "minecraft", patterns: [/minecraft/i, /\bmc\b/i, /hypixel/i, /parkour/i] },
  { tag: "roblox", patterns: [/roblox/i, /brookhaven/i] },
  { tag: "valorant", patterns: [/valorant/i, /\bvalo\b/i, /ace clutch/i] },
  { tag: "warzone", patterns: [/warzone/i, /call of duty/i, /\bcod\b/i, /modern warfare/i] },
  { tag: "apex", patterns: [/apex legends/i, /\bapex\b/i] },
  // Avoid bare \blol\b — matches "lol" (laughing) in funny clip titles
  { tag: "league", patterns: [/league of legends/i, /wild rift/i, /\blol\s*(gameplay|montage|rank|challenger|shorts?)\b/i] },
  { tag: "fps", patterns: [/fps/i, /aimbot/i, /headshot/i, /sniper/i, /cs2/i, /counter.?strike/i] },
  { tag: "racing", patterns: [/racing/i, /forza/i, /need for speed/i, /f1\b/i] },
  { tag: "horror", patterns: [/horror/i, /scary/i, /jumpscare/i, /phasmophobia/i] },
  { tag: "fails", patterns: [/fail/i, /fails/i, /cringe/i, /embarrass/i] },
  { tag: "rage", patterns: [/rage/i, /angry/i, /meltdown/i, /loses it/i] },
  { tag: "clutch", patterns: [/clutch/i, /1v[2-5]/i, /insane play/i, /outplay/i] },
  { tag: "funny", patterns: [/funny/i, /comedy/i, /laugh/i, /hilarious/i, /meme/i] },
  { tag: "reacts", patterns: [/reacts?/i, /reaction/i] },
  { tag: "streamer", patterns: [/streamer/i, /twitch/i, /kick\.com/i, /live react/i, /clips?\b/i] },
  { tag: "sports", patterns: [/nba/i, /nfl/i, /fifa/i, /fc\s?2[45]/i, /soccer/i, /basketball/i] },
  { tag: "mobile", patterns: [/mobile gaming/i, /pubg mobile/i, /cod mobile/i, /free fire/i] },
  { tag: "shorts", patterns: [/shorts?/i, /viral clip/i, /clip of the/i] },
  { tag: "gaming", patterns: [/gaming/i, /gameplay/i, /gamer/i, /esports/i] },
];

const GENERIC = new Set(["gaming", "shorts", "streamer", "funny", "reacts"]);

function normalizeTag(tag: string) {
  return tag.trim().toLowerCase().replace(/^#+/, "").replace(/\s+/g, "-");
}

function matchesAny(text: string, patterns: RegExp[]) {
  return patterns.some((pattern) => pattern.test(text));
}

function scoreRules(text: string, rules: Array<{ tag: string; patterns: RegExp[] }>, counts: Map<string, number>, weight = 1) {
  for (const rule of rules) {
    if (matchesAny(text, rule.patterns)) {
      counts.set(rule.tag, (counts.get(rule.tag) ?? 0) + weight);
    }
  }
}

/** Pull creator slug from clip-farm handles like QUALITYCASEOH / CaseOhClips. */
function creatorFromHandle(handle: string): string | null {
  const clean = handle.replace(/^@/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const rule of CREATOR_RULES) {
    if (matchesAny(clean, rule.patterns) || matchesAny(handle, rule.patterns)) return rule.tag;
  }

  const stripped = clean
    .replace(/^(quality|best|funny|daily|viral|official|the|only)/, "")
    .replace(/(clips?|moments?|fails?|edits?|archive|compilations?|shorts?)$/g, "");

  if (stripped.length >= 4 && stripped !== clean) {
    return normalizeTag(stripped);
  }
  return null;
}

function titleCreatorHits(titles: string[]) {
  const hits = new Map<string, number>();
  for (const title of titles) {
    for (const rule of CREATOR_RULES) {
      if (matchesAny(title, rule.patterns)) {
        hits.set(rule.tag, (hits.get(rule.tag) ?? 0) + 1);
      }
    }
  }
  return hits;
}

/**
 * Infer niche tags from a source handle + recent post titles.
 * Creator tags only stick when the channel is about that person — not a one-off title mention.
 */
export function inferNicheTags(input: {
  handle?: string;
  titles?: string[];
  platform?: string;
  maxTags?: number;
}): string[] {
  const maxTags = input.maxTags ?? 4;
  const contentCounts = new Map<string, number>();
  const titles = input.titles ?? [];
  const titleCount = Math.max(titles.length, 1);

  const handleCreator = input.handle ? creatorFromHandle(input.handle) : null;
  const creators: string[] = [];

  if (handleCreator) {
    creators.push(handleCreator);
  }

  // Title-only creators require majority focus (avoids CaseOh on multi-streamer GTA channels)
  const titleHits = titleCreatorHits(titles);
  const distinctCreators = [...titleHits.keys()];
  const isMultiStreamer = distinctCreators.length >= 3;

  if (!isMultiStreamer) {
    for (const [tag, hits] of titleHits) {
      if (handleCreator === tag) continue;
      const ratio = hits / titleCount;
      if (hits >= 4 || ratio >= 0.5) {
        creators.push(tag);
      }
    }
  }

  if (input.handle) {
    scoreRules(input.handle, CONTENT_RULES, contentCounts, 1);
  }
  for (const title of titles) {
    scoreRules(title, CONTENT_RULES, contentCounts, 1);
  }

  // Variety clip channels (mentions people but isn't one creator's farm) → streamer + games
  if (!handleCreator && distinctCreators.length >= 1) {
    contentCounts.set("streamer", (contentCounts.get("streamer") ?? 0) + 3);
  } else if (isMultiStreamer) {
    contentCounts.set("streamer", (contentCounts.get("streamer") ?? 0) + 3);
  }

  const contentRanked = [...contentCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag);

  const specific = contentRanked.filter((t) => !GENERIC.has(t));
  const soft = contentRanked.filter((t) => GENERIC.has(t));

  const merged = [...creators, ...specific, ...soft]
    .filter((tag, i, arr) => tag && arr.indexOf(tag) === i)
    .slice(0, maxTags);

  if (merged.length === 0) {
    // X mentor mode: don't invent gaming tags when title peek finds nothing.
    if (input.platform === "x") return ["hype", "news"];
    if (input.platform === "youtube" || input.platform === "tiktok" || input.platform === "instagram") {
      return ["gaming", "shorts"];
    }
    return ["general"];
  }

  if (creators.length > 0 && !merged.includes("streamer") && merged.length < maxTags) {
    merged.push("streamer");
  }

  return merged.map(normalizeTag).slice(0, maxTags);
}

export function mergeNicheTags(manual: string[], inferred: string[], maxTags = 5) {
  const out: string[] = [];
  for (const tag of [...manual, ...inferred].map(normalizeTag)) {
    if (!tag || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= maxTags) break;
  }
  return out;
}
