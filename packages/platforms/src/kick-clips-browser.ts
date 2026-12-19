import { chromium, type Browser, type Page } from "playwright";

export type TopKickClip = {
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
  thumbnailUrl: string | null;
  platform: "kick";
};

type PlaywrightProxy = { server: string; username?: string; password?: string };

const BROWSE_URL = "https://kick.com/browse/clips";
const CACHE_MS = Number(process.env.KICK_CLIPS_CACHE_MS ?? 20 * 60_000);
const SKIP_CATEGORIES =
  /\b(pools?,?\s*hot tubs?|bikinis?|casino|slots|gambling|18\+|mature)\b/i;
const NSFW_RE =
  /\b(nsfw|onlyfans|only fans|porn|nude|nudes|naked|strip(?:per| club)?|past(?:y|ies)|sex(?:y| tape)?|xxx|bikini|lingerie|thong|topless|boobs?|hentai|horny)\b/i;
const LANGUAGE_LABELS = [
  "English",
  "Spanish",
  "Portuguese",
  "French",
  "German",
  "Italian",
  "Turkish",
  "Arabic",
  "Russian",
  "Japanese",
  "Korean",
  "Chinese",
  "Polish",
  "Dutch",
  "Hungarian",
  "Romanian",
  "Czech",
  "Swedish",
  "Norwegian",
  "Danish",
  "Finnish",
  "Greek",
  "Hindi",
  "Thai",
  "Vietnamese",
  "Indonesian",
  "Ukrainian",
];
const NON_ENGLISH_RE =
  /\b(el|la|los|las|una|unos|del|para|como|pero|porque|después|despues|está|esta|con|por|nene|nenes|reaccion|reacción|mansión|mansion|navidad|hola|playa|yate|abone|olmazsan|oyun|yok|kanki|túl|éltem|não|nao|você|voce|uma|pour|avec|und|nicht|ich)\b/i;

let clipCache: { at: number; clips: TopKickClip[] } | null = null;
let listLock: Promise<void> = Promise.resolve();
const channelEnglishCache = new Map<string, { at: number; english: boolean }>();

function withListLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = listLock.then(fn, fn);
  listLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function mediaProxy(): PlaywrightProxy | null {
  const raw = process.env.MEDIA_PROXY?.trim() || process.env.KICK_CLIPS_PROXY?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw.includes("://") ? raw : `http://${raw}`);
    const username = url.username ? decodeURIComponent(url.username) : undefined;
    const password = url.password ? decodeURIComponent(url.password) : undefined;
    url.username = "";
    url.password = "";
    return {
      server: url.toString().replace(/\/$/, ""),
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    };
  } catch {
    return { server: raw };
  }
}

function parseViews(text: string): number | null {
  const match = text.replace(/,/g, "").match(/([\d.]+)\s*([KMB])?\s*views/i);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return null;
  const suffix = (match[2] ?? "").toUpperCase();
  const mult = suffix === "K" ? 1_000 : suffix === "M" ? 1_000_000 : suffix === "B" ? 1_000_000_000 : 1;
  return Math.round(n * mult);
}

function parseDuration(text: string): number | null {
  const match = text.trim().match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  if (match[3] != null) {
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

function challenged(title: string, body: string) {
  return /just a moment|verify you are human|attention required|cf-browser-verification/i.test(
    `${title}\n${body}`,
  );
}

function hasNonLatinScript(text: string) {
  return /[\u0400-\u04FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(text);
}

function titleLooksNonEnglish(title: string) {
  const text = title.trim();
  if (!text) return false;
  if (hasNonLatinScript(text)) return true;
  if (/[áéíóúñÁÉÍÓÚÑ¿¡]/.test(text)) return true;
  if (/[ğüşıöçĞÜŞİÖÇ]/.test(text)) return true;
  return NON_ENGLISH_RE.test(text);
}

function titleLooksEnglish(title: string) {
  const text = title.trim();
  if (!text || titleLooksNonEnglish(text)) return false;
  return /\b(the|and|into|this|that|with|you|for|what|when|just|not|ready|after|before|from|have|was|were)\b/i.test(
    text,
  );
}

function languageLabelFromText(text: string) {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.find((line) => LANGUAGE_LABELS.includes(line)) ?? null;
}

function recentTitlesFromChannel(text: string) {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const start = lines.findIndex((line) => /^recent broadcasts$/i.test(line));
  if (start < 0) return [];
  const titles: string[] = [];
  for (let i = start + 1; i < lines.length && titles.length < 4; i++) {
    const line = lines[i] ?? "";
    if (/^top clips$/i.test(line) || /^recently streamed/i.test(line)) break;
    if (/^\d/.test(line) || /views$/i.test(line) || /^·/.test(line) || /ago$/i.test(line)) continue;
    if (LANGUAGE_LABELS.includes(line) || /^irl$/i.test(line)) continue;
    titles.push(line);
  }
  return titles;
}

async function acceptMatureGate(page: Page) {
  const adult = page.getByRole("button", { name: /i am 18\+/i });
  if ((await adult.count()) > 0 && (await adult.first().isVisible().catch(() => false))) {
    await adult.first().click({ timeout: 4000 }).catch(() => undefined);
    await page.waitForTimeout(600);
  }
}

async function channelIsEnglish(page: Page, slug: string) {
  const cached = channelEnglishCache.get(slug);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.english;

  await page.goto(`https://kick.com/${slug}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await acceptMatureGate(page);
  await page.getByText("Recent broadcasts").first().waitFor({ timeout: 12_000 }).catch(() => undefined);
  await page.waitForTimeout(1800);
  const title = await page.title();
  const body = await page.locator("body").innerText().catch(() => "");
  if (challenged(title, body)) {
    throw new Error("Kick channel page asked for a human check");
  }

  const label = languageLabelFromText(body);
  let english = false;
  if (label) {
    english = label === "English";
  } else {
    const titles = recentTitlesFromChannel(body);
    const nonEnglish = titles.filter((item) => titleLooksNonEnglish(item)).length;
    const englishTitles = titles.filter((item) => titleLooksEnglish(item)).length;
    english = titles.length > 0 && nonEnglish === 0 && englishTitles > 0;
  }

  channelEnglishCache.set(slug, { at: Date.now(), english });
  return english;
}

async function keepEnglishKickClips(page: Page, clips: TopKickClip[], limit: number) {
  const kept: TopKickClip[] = [];
  for (const clip of clips) {
    if (titleLooksNonEnglish(clip.title)) continue;
    const slug = clip.clipUrl.split("/")[3] ?? "";
    if (!slug) continue;
    const english = await channelIsEnglish(page, slug);
    if (!english) continue;
    kept.push({
      ...clip,
      rank: kept.length + 1,
      language: "en",
    });
    if (kept.length >= limit) break;
  }
  return kept;
}

async function clickIfPresent(page: Page, selector: string) {
  const loc = page.locator(selector).first();
  if ((await loc.count()) === 0) return false;
  if (!(await loc.isVisible().catch(() => false))) return false;
  await loc.click({ timeout: 5000 });
  return true;
}

async function applyTopWeekFilters(page: Page) {
  await clickIfPresent(page, 'button[aria-label="Sort by Views"]');
  const opened =
    (await clickIfPresent(page, 'button:text-is("Filter")')) ||
    (await clickIfPresent(page, 'button[aria-label="Sort & filter"]'));
  if (!opened) return;

  const views = page.getByRole("radio", { name: /^views$/i });
  if ((await views.count()) > 0) await views.first().click({ timeout: 4000 }).catch(() => undefined);
  const week = page.getByRole("radio", { name: /last week/i });
  if ((await week.count()) > 0) await week.first().click({ timeout: 4000 }).catch(() => undefined);
  const show = page.getByRole("button", { name: /show results/i });
  if ((await show.count()) > 0) await show.first().click({ timeout: 4000 }).catch(() => undefined);
  else await page.keyboard.press("Escape").catch(() => undefined);
  await page.waitForSelector("[data-testid='clips-card']", { timeout: 20_000 });
}

async function readCards(page: Page) {
  return page.$$eval("[data-testid='clips-card']", (cards) =>
    cards.map((card) => {
      const node = card as unknown as {
        innerText?: string;
        querySelector: (selector: string) => { getAttribute: (name: string) => string | null } | null;
        querySelectorAll: (
          selector: string,
        ) => ArrayLike<{ getAttribute: (name: string) => string | null; textContent: string | null }>;
      };
      const text = node.innerText ?? "";
      const lines = text
        .split("\n")
        .map((line: string) => line.trim())
        .filter(Boolean);
      const thumb =
        node.querySelector("img")?.getAttribute("src") ||
        node.querySelector("img")?.getAttribute("srcset") ||
        "";
      const anchors = Array.from(node.querySelectorAll("a"));
      const channelHref =
        anchors
          .map((a) => a.getAttribute("href") || "")
          .find((href) => /^\/[A-Za-z0-9_]+$/.test(href)) ?? "";
      const category =
        anchors
          .map((a) => ({
            href: a.getAttribute("href") || "",
            text: (a.textContent || "").trim(),
          }))
          .find((a) => a.href.startsWith("/category/"))?.text ?? "";
      return { lines, thumb, channelHref, category, text };
    }),
  );
}

function cardsToClips(
  cards: Array<{
    lines: string[];
    thumb: string;
    channelHref: string;
    category: string;
    text: string;
  }>,
): TopKickClip[] {
  const clips: TopKickClip[] = [];
  const seen = new Set<string>();
  for (const card of cards) {
    const clipId = card.thumb.match(/clip_[A-Za-z0-9]+/)?.[0];
    const slug = card.channelHref.replace(/^\//, "");
    if (!clipId || !slug || seen.has(clipId)) continue;
    if (SKIP_CATEGORIES.test(card.category)) continue;
    const durationSeconds = parseDuration(card.lines[0] ?? "");
    const views = parseViews(card.text);
    const viewsIdx = card.lines.findIndex((line) => /views$/i.test(line));
    const channel = (viewsIdx >= 0 ? card.lines[viewsIdx + 1] : "") || slug;
    const titleLine = (viewsIdx >= 0 ? card.lines[viewsIdx + 2] : "") || clipId;
    if (NSFW_RE.test(`${titleLine} ${channel} ${slug} ${card.category}`)) continue;
    seen.add(clipId);
    const createdLabel =
      card.lines.find((line) => /ago$/i.test(line))?.replace(/^·\s*/, "") ?? null;
    clips.push({
      rank: clips.length + 1,
      clipId,
      channel,
      title: titleLine,
      views,
      durationSeconds,
      createdLabel,
      language: null,
      game: card.category || null,
      clipUrl: `https://kick.com/${slug}/clips/${clipId}`,
      thumbnailUrl: card.thumb || null,
      platform: "kick",
    });
  }
  return clips;
}

async function listOnce(proxy: PlaywrightProxy | null, limit: number): Promise<TopKickClip[]> {
  const headless = process.env.KICK_CLIPS_HEADLESS !== "0";
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({
      headless,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--mute-audio",
      ],
      ...(proxy ? { proxy } : {}),
    });
    const context = await browser.newContext({
      viewport: { width: 1400, height: 1000 },
      locale: "en-US",
      userAgent:
        process.env.KICK_CLIPS_UA?.trim() ||
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    });
    const page = await context.newPage();
    const res = await page.goto(BROWSE_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForTimeout(2500);
    const title = await page.title();
    const body = await page.locator("body").innerText().catch(() => "");
    if (challenged(title, body) || (res && res.status() === 403)) {
      throw new Error("Kick clips page asked for a human check");
    }
    await page.waitForSelector("[data-testid='clips-card']", { timeout: 25_000 });
    await applyTopWeekFilters(page);
    for (let i = 0; i < 8; i++) {
      const count = await page.locator("[data-testid='clips-card']").count();
      if (count >= 36) break;
      await page.mouse.wheel(0, 2200);
      await page.waitForTimeout(700);
    }
    const cards = await readCards(page);
    const clips = cardsToClips(cards);
    if (!clips.length) throw new Error("Kick clips page returned no clip cards");
    const english = await keepEnglishKickClips(page, clips, Math.max(limit, 20));
    if (!english.length) throw new Error("Kick clips page returned no English clips");
    return english;
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

/**
 * Top English Kick clips from the public browse page, sorted by views for the last week.
 * Uses the worker browser. No private Kick API.
 */
export async function listTopKickClips(opts?: {
  limit?: number;
  force?: boolean;
}): Promise<TopKickClip[]> {
  const limit = Math.min(40, Math.max(1, opts?.limit ?? 20));
  if (!opts?.force && clipCache && Date.now() - clipCache.at < CACHE_MS && clipCache.clips.length) {
    return clipCache.clips.slice(0, limit);
  }

  return withListLock(async () => {
    if (!opts?.force && clipCache && Date.now() - clipCache.at < CACHE_MS && clipCache.clips.length) {
      return clipCache.clips.slice(0, limit);
    }
    const proxy = mediaProxy();
    let clips: TopKickClip[];
    try {
      clips = await listOnce(null, limit);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!proxy) throw err;
      console.warn(`[kick-clips] direct browse failed (${message}); retrying with media proxy`);
      clips = await listOnce(proxy, limit);
    }
    clipCache = { at: Date.now(), clips };
    console.log(`[kick-clips] listed ${clips.length} clips`);
    return clips.slice(0, limit);
  });
}
