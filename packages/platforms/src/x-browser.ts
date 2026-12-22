import { access, readFile, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Cookie, type Page } from "playwright";
import {
  visionRecoverComposer,
  visionRecoverPostClick,
  xBrowserVisionConfigured,
} from "./x-browser-vision";

export type XBrowserPublishKind = "reply" | "quote";
export { xBrowserVisionConfigured } from "./x-browser-vision";

type NetscapeCookie = {
  domain: string;
  includeSubdomains: boolean;
  path: string;
  secure: boolean;
  expires: number;
  name: string;
  value: string;
};

let publishLock: Promise<void> = Promise.resolve();

function withPublishLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = publishLock.then(fn, fn);
  publishLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(label)), ms);
    }),
  ]);
}

export type XBrowserCreateTweetHook = (info: {
  postId: string | null;
  phase: "request" | "response";
}) => void | Promise<void>;

function cookieEnvRaw(): string | null {
  return (
    process.env.X_COOKIES?.trim() ||
    process.env.TWITTER_COOKIES?.trim() ||
    process.env.YOUTUBE_COOKIES?.trim() ||
    process.env.SOCIAL_COOKIES?.trim() ||
    null
  );
}

function cookieEnvFile(): string | null {
  return process.env.X_COOKIES_FILE?.trim() || process.env.TWITTER_COOKIES_FILE?.trim() || null;
}

/** True when Netscape jar likely has an X login session (auth_token). */
export function xBrowserPublishConfigured() {
  const raw = cookieEnvRaw();
  if (raw && /auth_token/i.test(raw)) return true;
  const file = cookieEnvFile();
  return Boolean(file);
}

function parseNetscapeCookies(body: string): NetscapeCookie[] {
  const out: NetscapeCookie[] = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split("\t");
    if (parts.length < 7) continue;
    const [domain, flag, cookiePath, secure, expires, name, ...valueParts] = parts;
    if (!domain || !name) continue;
    out.push({
      domain,
      includeSubdomains: String(flag).toUpperCase() === "TRUE",
      path: cookiePath || "/",
      secure: String(secure).toUpperCase() === "TRUE",
      expires: Number(expires) || 0,
      name,
      value: valueParts.join("\t"),
    });
  }
  return out;
}

function toPlaywrightCookies(rows: NetscapeCookie[]): Cookie[] {
  const now = Math.floor(Date.now() / 1000);
  return rows
    .filter((r) => {
      const d = r.domain.replace(/^\./, "").toLowerCase();
      return (
        d === "x.com" ||
        d.endsWith(".x.com") ||
        d === "twitter.com" ||
        d.endsWith(".twitter.com")
      );
    })
    .filter((r) => !r.expires || r.expires > now || r.expires === 0)
    .map((r) => {
      const domain = r.domain.startsWith(".") ? r.domain : r.domain;
      const cookie: Cookie = {
        name: r.name,
        value: r.value,
        domain,
        path: r.path || "/",
        expires: r.expires > 0 ? r.expires : -1,
        httpOnly: /auth_token|kdt|twid/i.test(r.name),
        secure: r.secure || true,
        sameSite: "None",
      };
      return cookie;
    });
}

async function loadXCookieJar(): Promise<Cookie[]> {
  const file = cookieEnvFile();
  let body = "";
  if (file) {
    await access(file);
    body = await readFile(file, "utf8");
  } else {
    const raw = cookieEnvRaw();
    if (!raw) {
      throw new Error(
        "X browser publish needs X_COOKIES (Netscape jar with auth_token) or X_COOKIES_FILE on the worker",
      );
    }
    body = raw.includes("\n") ? raw : raw.replace(/\\n/g, "\n");
    const dir = path.join(os.tmpdir(), "clipsey-x-browser");
    await mkdir(dir, { recursive: true });
    const tmp = path.join(dir, "x-cookies.txt");
    await writeFile(tmp, body.endsWith("\n") ? body : `${body}\n`, "utf8");
  }

  const cookies = toPlaywrightCookies(parseNetscapeCookies(body));
  if (!cookies.some((c) => c.name === "auth_token")) {
    throw new Error(
      "X cookie jar has no auth_token — export a logged-in x.com session (Netscape format) into X_COOKIES",
    );
  }
  return cookies;
}

type PlaywrightProxy = { server: string; username?: string; password?: string };

/** Sticky residential exit for quote/reply browser. Set X_BROWSER_USE_PROXY=0 to force direct. */
function mediaProxyEntry(): string | null {
  // Default ON when MEDIA_PROXY is configured. Navigation still fails fast if CONNECT hangs.
  if (process.env.X_BROWSER_USE_PROXY === "0") return null;
  const dedicated =
    process.env.X_BROWSER_PROXY?.trim() ||
    process.env.MEDIA_PROXY?.trim() ||
    process.env.HTTPS_PROXY?.trim() ||
    process.env.HTTP_PROXY?.trim();
  if (dedicated) return dedicated;
  const pool = process.env.MEDIA_PROXY_POOL?.trim();
  if (pool) {
    const first = pool.split(/[\n,]/)[0]?.trim();
    if (first) return first;
  }
  return null;
}

/** Sticky proxy first, then direct if the tunnel fails. */
function browserProxyAttempts(): Array<PlaywrightProxy | null> {
  const entry = mediaProxyEntry();
  if (!entry) return [null];
  const variants = toPlaywrightProxyVariants(entry);
  // Split auth first — Chromium rejects embedded user:pass on some hosts.
  // Embedded stays as the second try; direct is last if both tunnels fail.
  const ordered = variants.length > 1 ? [variants[1]!, variants[0]!] : variants;
  return [...ordered, null];
}

function normalizeProxy(entry: string): string {
  const raw = entry.trim();
  if (/^(?:https?|socks5h?):\/\//i.test(raw)) return raw;
  const parts = raw.split(":");
  if (parts.length >= 4) {
    return `http://${parts[2]}:${parts.slice(3).join(":")}@${parts[0]}:${parts[1]}`;
  }
  return raw;
}

/**
 * Build proxy configs to try. Embedded user:pass in `server` is what Chromium on Railway
 * successfully CONNECTed with; split username/password caused ERR_TUNNEL_CONNECTION_FAILED.
 */
function toPlaywrightProxyVariants(entry: string): PlaywrightProxy[] {
  const normalized = normalizeProxy(entry);
  const variants: PlaywrightProxy[] = [{ server: normalized }];
  try {
    const u = new URL(normalized);
    if (u.username || u.password) {
      variants.push({
        server: `${u.protocol}//${u.host}`,
        username: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
      });
    }
  } catch {
    // keep embedded-only
  }
  return variants;
}

function proxyLogLabel(proxy: PlaywrightProxy | null): string {
  if (!proxy) return "direct";
  try {
    const u = new URL(proxy.server.includes("://") ? proxy.server : `http://${proxy.server}`);
    return `${u.host}${proxy.username || u.username ? "+auth" : ""}`;
  } catch {
    return "proxy";
  }
}

function isProxyTunnelError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_CONNECTION_FAILED|ERR_SOCKS_CONNECTION_FAILED|ERR_INVALID_AUTH_CREDENTIALS|tunnel connection failed|proxy.?connect|chrome-error:\/\/chromewebdata|Timed out loading X|page\.goto:.*Timeout/i.test(
    msg,
  );
}

/** Escape only for pre-composer blockers (lightbox). Never call once quote/reply compose is open. */
async function dismissBlockingLayers(page: Page) {
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(200);
  }
  const mask = page.locator('#layers [data-testid="mask"]');
  if (await mask.count()) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(300);
  }
}

function statusIdFromUrl(url: string): string | null {
  const m = url.match(/status\/(\d{5,})/i);
  return m?.[1] ?? null;
}

/** Prefer the modal composer inside [role="dialog"] — status pages also have a background inline reply box behind the mask! */
const COMPOSER_SEL =
  '[data-testid="tweetTextarea_0"], textarea[aria-label="Post your reply"], textarea[aria-label="Add a comment"], textarea[aria-label*="Post text"], textarea[aria-label*="comment" i], textarea[placeholder*="reply" i], [role="dialog"] textarea, [role="textbox"][contenteditable="true"]';
const DIALOG_TEXTAREA_SEL = `[role="dialog"] :is(${COMPOSER_SEL})`;
const ANY_TEXTAREA_SEL = COMPOSER_SEL;
const TWEET_ARTICLE_SEL = 'article[data-testid="tweet"], article';

async function activeComposerLocator(page: Page) {
  const dlg = page.locator(DIALOG_TEXTAREA_SEL).first();
  if ((await dlg.count().catch(() => 0)) > 0) return dlg;
  return page.locator(ANY_TEXTAREA_SEL).first();
}

async function composerHasSnippet(page: Page, snippet: string): Promise<boolean> {
  return page.evaluate((needle) => {
    const doc = (globalThis as unknown as { document: DocumentLike }).document;
    const boxes = [
      ...Array.from(doc.querySelectorAll('[role="dialog"] [data-testid="tweetTextarea_0"]')),
      ...Array.from(doc.querySelectorAll('[data-testid="tweetTextarea_0"]')),
      ...Array.from(doc.querySelectorAll('textarea[aria-label="Post your reply"], textarea[aria-label="Add a comment"], textarea[aria-label*="Post text"], [role="dialog"] textarea, [role="textbox"][contenteditable="true"]')),
    ];
    const blob = boxes
      .map((el) => `${(el as ElementLike & { value?: string }).value || ""} ${el.textContent || ""}`)
      .join(" ");
    const spans = Array.from(doc.querySelectorAll('[data-text="true"]'));
    const spanBlob = spans.map((el) => el.textContent || "").join("");
    return blob.includes(needle) || spanBlob.includes(needle);
  }, snippet);
}

/** Typeahead steals keystrokes — only act when dropdown options actually exist in DOM. */
async function dismissComposerTypeahead(page: Page) {
  const open = await withHardDeadline(
    page.evaluate(() => {
      const doc = (globalThis as unknown as { document: DocumentLike }).document;
      return Boolean(
        doc.querySelector('[data-testid="typeaheadResult"]') ||
          doc.querySelector('[role="listbox"] [role="option"]'),
      );
    }),
    1_500,
    false,
  );
  if (!open) return;
  // Never Escape (drops quote card) and never wait on [data-testid="attachments"]
  // (replies don't have one — clicking it without timeout stalled replies 60s!).
  await withHardDeadline(
    page.evaluate(() => {
      const doc = (globalThis as unknown as { document: DocumentLike }).document;
      const box = (doc.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"]') ||
        doc.querySelector('[data-testid="tweetTextarea_0"]') ||
        doc.querySelector('textarea[aria-label="Post your reply"]') ||
        doc.querySelector('textarea[aria-label="Add a comment"]') ||
        doc.querySelector('[role="dialog"] textarea') ||
        doc.querySelector('[role="textbox"][contenteditable="true"]')) as
        | (ElementLike & { blur?: () => void; focus?: () => void })
        | null;
      box?.blur?.();
      box?.focus?.();
    }),
    1_500,
    undefined,
  );
  await sleep(100);
}

async function clearComposer(page: Page) {
  await dismissComposerTypeahead(page);
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(120);
}

async function postButtonEnabled(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const doc = (globalThis as unknown as { document: DocumentLike }).document;
    const dlgNodes = Array.from(
      doc.querySelectorAll(
        '[role="dialog"] [data-testid="tweetButton"], [role="dialog"] [data-testid="tweetButtonInline"]',
      ),
    );
    const nodes = dlgNodes.length
      ? dlgNodes
      : Array.from(
          doc.querySelectorAll('[data-testid="tweetButton"], [data-testid="tweetButtonInline"]'),
        );
    const fallback = nodes.length
      ? nodes
      : Array.from(doc.querySelectorAll("button")).filter((el) => {
          const label = el.getAttribute("aria-label") || "";
          const text = (el.textContent || "").replace(/\s+/g, " ").trim();
          return (text === "Reply" || text === "Post") && !/replies\.\s*reply/i.test(label);
        });
    return fallback.some(
      (el) =>
        el.getAttribute("aria-disabled") !== "true" &&
        !el.hasAttribute("disabled") &&
        el.offsetParent !== null,
    );
  });
}

async function waitPostButtonEnabled(page: Page, timeoutMs = 6_000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await postButtonEnabled(page)) return true;
    await page.waitForTimeout(200);
  }
  return false;
}

async function fillComposerViaDom(page: Page, text: string) {
  // page.evaluate — not locator.evaluate — so typeahead can't block actionability for 30s.
  await page.evaluate((value) => {
    const doc = (globalThis as unknown as {
      document: DocumentLike & {
        execCommand: (a: string, b: boolean, c?: string) => boolean;
        getSelection: () => { removeAllRanges: () => void; addRange: (r: unknown) => void } | null;
        createRange: () => {
          selectNodeContents: (n: unknown) => void;
          collapse: (toStart?: boolean) => void;
        };
      };
    }).document;
    const el = (doc.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"]') ||
      doc.querySelector('[data-testid="tweetTextarea_0"]') ||
      doc.querySelector('textarea[aria-label="Post your reply"]') ||
      doc.querySelector('textarea[aria-label="Add a comment"]') ||
      doc.querySelector('[role="dialog"] textarea') ||
      doc.querySelector('textarea[aria-label*="Post text"]') ||
      doc.querySelector('[role="textbox"][contenteditable="true"]')) as
      | (ElementLike & { focus: () => void; value?: string; tagName?: string })
      | null;
    if (!el) throw new Error("tweetTextarea_0 missing");
    el.focus();
    if ((el.tagName || "").toLowerCase() === "textarea") {
      el.value = value;
      (el as ElementLike & { dispatchEvent?: (ev: unknown) => void }).dispatchEvent?.(
        new Event("input", { bubbles: true }),
      );
      return;
    }
    const sel = doc.getSelection?.();
    const range = doc.createRange?.();
    if (sel && range) {
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    doc.execCommand("selectAll", false);
    doc.execCommand("insertText", false, value);
  }, text);
}

/**
 * Draft.js often shows textContent from execCommand without enabling Post.
 * Prefer keyboard input events; only accept a fill when the Post button enables.
 */
async function fillComposer(page: Page, text: string) {
  const box = await activeComposerLocator(page);
  await box.waitFor({ state: "visible", timeout: 20_000 });
  await box.click({ timeout: 5_000, force: true }).catch(() => undefined);
  await dismissComposerTypeahead(page);
  await page.waitForTimeout(150);

  const snippet = text.slice(0, Math.min(18, text.length)).trim();

  const methods: Array<{ name: string; run: () => Promise<void> }> = [
    {
      name: "insertText",
      run: async () => {
        const b = await activeComposerLocator(page);
        await b.click({ force: true, timeout: 3_000 }).catch(() => undefined);
        await page.keyboard.insertText(text);
      },
    },
    {
      name: "keyboard.type",
      run: async () => {
        const b = await activeComposerLocator(page);
        await b.click({ force: true, timeout: 3_000 }).catch(() => undefined);
        await page.keyboard.type(text, { delay: 10 });
        await dismissComposerTypeahead(page);
      },
    },
    {
      name: "execCommand",
      run: async () => {
        await fillComposerViaDom(page, text);
      },
    },
  ];

  for (const method of methods) {
    const hasText = await composerHasSnippet(page, snippet.slice(0, 8));
    if (hasText) await clearComposer(page);
    else await dismissComposerTypeahead(page);

    console.log(`[x-browser] filling composer via ${method.name}`);
    await method.run();

    let sawText = false;
    for (let i = 0; i < 15; i++) {
      if (await composerHasSnippet(page, snippet)) {
        sawText = true;
        break;
      }
      await page.waitForTimeout(200);
    }
    if (!sawText) {
      console.warn(`[x-browser] ${method.name}: text not visible yet`);
      continue;
    }

    if (await waitPostButtonEnabled(page, 7_000)) {
      console.log(`[x-browser] composer ready via ${method.name} (Post enabled)`);
      return;
    }
    console.warn(
      `[x-browser] ${method.name}: text visible but Post stayed disabled — trying next input method`,
    );
  }

  const saw = await page
    .evaluate(() => {
      const doc = (globalThis as unknown as { document: DocumentLike }).document;
      const el =
        doc.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"]') ||
        doc.querySelector('[data-testid="tweetTextarea_0"]') ||
        doc.querySelector('textarea[aria-label="Post your reply"]') ||
        doc.querySelector('textarea[aria-label="Add a comment"]') ||
        doc.querySelector('[role="dialog"] textarea') ||
        doc.querySelector('[role="textbox"][contenteditable="true"]');
      const value = (el as (ElementLike & { value?: string }) | null)?.value || "";
      return `${value} ${el?.textContent || ""}`.replace(/\s+/g, " ").trim().slice(0, 100);
    })
    .catch(() => "");
  throw new Error(
    `Composer text did not enable Post (expected snip "${snippet}", saw "${saw}")`,
  );
}

async function isDialogComposerStillOpen(page: Page, wasInDialog: boolean): Promise<boolean> {
  if (wasInDialog) {
    return (await page.locator(DIALOG_TEXTAREA_SEL).count().catch(() => 0)) > 0;
  }
  return (await page.locator(ANY_TEXTAREA_SEL).count().catch(() => 0)) > 0;
}

async function clickPost(page: Page, capture?: CreateTweetCapture) {
  if (capture?.seen) return;
  if (!(await waitPostButtonEnabled(page, 8_000))) {
    if (capture?.seen) return;
    throw new Error("Post button stayed disabled — draft did not register with X composer");
  }

  const inDialog = (await page.locator(DIALOG_TEXTAREA_SEL).count().catch(() => 0)) > 0;
  const btnSel = inDialog
    ? '[role="dialog"] [data-testid="tweetButton"], [role="dialog"] [data-testid="tweetButtonInline"]'
    : '[data-testid="tweetButton"], [data-testid="tweetButtonInline"]';

  const legacyBtn = page
    .locator(btnSel)
    .filter({ hasNot: page.locator('[aria-disabled="true"]') })
    .first();
  const btn =
    (await legacyBtn.count().catch(() => 0)) > 0
      ? legacyBtn
      : page
          .locator(inDialog ? '[role="dialog"] button' : "button")
          .filter({ hasText: /^(Reply|Post)$/ })
          .filter({ hasNot: page.locator('[aria-disabled="true"], [disabled]') })
          .first();

  // Button click first — Control+Enter alone often no-ops in the reply modal.
  console.log(`[x-browser] clicking Post button (inDialog=${inDialog})`);
  try {
    await btn.click({ timeout: 5_000 });
  } catch {
    if (capture?.seen) return;
    await btn.click({ force: true, timeout: 3_000 }).catch(() => undefined);
  }
  // Wait briefly for CreateTweet / modal close before attempting any backup.
  for (let i = 0; i < 6; i++) {
    if (capture?.seen) return;
    if (!(await isDialogComposerStillOpen(page, inDialog))) return;
    await page.waitForTimeout(250);
  }

  // Keyboard backup ONLY if CreateTweet hasn't fired AND the modal composer is still open.
  if (capture?.seen) return;
  let composerOpen = await isDialogComposerStillOpen(page, inDialog);
  if (composerOpen) {
    console.log("[x-browser] composer still open — Control+Enter backup");
    const box = await activeComposerLocator(page);
    await box.click({ force: true, timeout: 2_500 }).catch(() => undefined);
    if (capture?.seen) return;
    await page.keyboard.press("Control+Enter").catch(() => undefined);
    await page.waitForTimeout(500);
    if (capture?.seen) return;
    // Force-click any remaining Post control (even if aria-disabled flapped).
    if (await isDialogComposerStillOpen(page, inDialog)) {
      const anyBtn = page.locator(btnSel).first();
      if (await anyBtn.count().catch(() => 0)) {
        console.log("[x-browser] force-click Post backup");
        await anyBtn.click({ force: true, timeout: 2_500 }).catch(() => undefined);
      }
    }
  }

  if (capture?.seen) return;
  composerOpen = await isDialogComposerStillOpen(page, inDialog);
  if (composerOpen && xBrowserVisionConfigured()) {
    console.warn("[x-browser] Post still open after clicks — vision assist");
    await visionRecoverPostClick(page).catch((err) => {
      console.warn(
        "[x-browser] vision Post recover failed",
        err instanceof Error ? err.message : err,
      );
    });
  }
}

type CreateTweetCapture = {
  seen: boolean;
  postId: string | null;
  /** X rejected the CreateTweet response. Do not salvage this as a live post. */
  rejected?: boolean;
};

function createTweetErrorMessage(body: unknown): string | null {
  const errors = (body as { errors?: Array<{ message?: string; code?: number }> } | null)?.errors;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  return errors
    .map((e) => {
      const message = e.message || "unknown";
      return e.code != null ? `${message} (${e.code})` : message;
    })
    .join("; ");
}

function rejectCreateTweet(capture: CreateTweetCapture | undefined, message: string): never {
  if (capture) {
    capture.rejected = true;
    capture.postId = null;
  }
  throw new Error(message);
}

function extractTweetIdFromCreateResponse(body: unknown): string | null {
  const root = body as {
    data?: {
      create_tweet?: { tweet_results?: { result?: Record<string, unknown> } };
      notetweet_create?: { tweet_results?: { result?: Record<string, unknown> } };
      create_retweet?: { retweet_results?: { result?: Record<string, unknown> } };
    };
  };
  const result =
    root?.data?.create_tweet?.tweet_results?.result ||
    root?.data?.notetweet_create?.tweet_results?.result ||
    root?.data?.create_retweet?.retweet_results?.result;
  if (result) {
    const direct = result.rest_id;
    if (typeof direct === "string" && /^\d{5,}$/.test(direct)) return direct;
    const nested = (result.tweet as { rest_id?: string } | undefined)?.rest_id;
    if (typeof nested === "string" && /^\d{5,}$/.test(nested)) return nested;
  }
  // Last resort: first rest_id (may be parent tweet — prefer typed paths above).
  const walk = (node: unknown, depth = 0): string | null => {
    if (!node || depth > 12) return null;
    if (typeof node === "object") {
      const obj = node as Record<string, unknown>;
      if (typeof obj.rest_id === "string" && /^\d{5,}$/.test(obj.rest_id)) {
        return obj.rest_id;
      }
      for (const v of Object.values(obj)) {
        const hit = walk(v, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(body);
}

function createTweetRequestHasQuote(postData: string | null, statusId: string): boolean {
  if (!postData) return false;
  try {
    const parsed = JSON.parse(postData) as {
      variables?: Record<string, unknown>;
    };
    const vars = parsed.variables ?? {};
    const quoteId = vars.quote_tweet_id ?? vars.quoted_tweet_id;
    if (String(quoteId) === statusId) return true;
    const attachment = String(vars.attachment_url ?? "");
    if (attachment.includes(`/status/${statusId}`)) return true;
    const reply = vars.reply as { in_reply_to_tweet_id?: unknown } | undefined;
    if (reply?.in_reply_to_tweet_id) return false;
  } catch {
    // postData may be form-encoded
  }
  if (new RegExp(`"in_reply_to_tweet_id"\\s*:\\s*"${statusId}"`).test(postData)) return false;
  return (
    new RegExp(`quote_tweet_id[^0-9]*${statusId}`).test(postData) ||
    new RegExp(`attachment_url[^\\s"]*/status/${statusId}`).test(postData)
  );
}

function isCreateTweetUrl(u: string) {
  return /\/graphql\/[^/?]+\/(CreateTweet|CreateRetweet|CreateScheduledTweet|CreateNoteTweet)/i.test(u);
}

/**
 * Confirm a post only after X's CreateTweet response. The request can still be
 * rejected (daily limit, auth). Marking published on the request hid those
 * errors and salvaged a failed post as success.
 * capture.seen is set as soon as the request fires so the Post click does not retry.
 */
async function waitPosted(
  page: Page,
  draftSnippet: string,
  opts?: {
    requireQuoteStatusId?: string;
    onCreateTweet?: XBrowserCreateTweetHook;
    capture?: CreateTweetCapture;
  },
): Promise<string | null> {
  console.log("[x-browser] waiting for CreateTweet request…");
  const seenPosts: string[] = [];
  const onRequest = (req: { method: () => string; url: () => string }) => {
    if (req.method() !== "POST") return;
    const u = req.url();
    if (/x\.com|twitter\.com/i.test(u)) seenPosts.push(`req ${u.slice(-100)}`);
  };
  page.on("request", onRequest);

  let request;
  try {
    request = await page.waitForRequest(
      (req) => req.method() === "POST" && isCreateTweetUrl(req.url()),
      { timeout: 60_000 },
    );
  } catch {
    page.off("request", onRequest);
    const dir = path.join(os.tmpdir(), "clipsey-x-browser");
    await mkdir(dir, { recursive: true }).catch(() => undefined);
    const shot = path.join(dir, `x-browser-fail-${Date.now()}.png`);
    await page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
    const recent = seenPosts.slice(-8).join(" | ") || "(no x.com POSTs seen)";
    throw new Error(
      `Post did not confirm (no CreateTweet request). Draft snip: "${draftSnippet.slice(0, 40)}". Recent posts: ${recent}. Screenshot: ${shot}. If it landed on X, use /MARK AS POSTED.`,
    );
  }
  page.off("request", onRequest);

  const postData = request.postData();
  if (opts?.requireQuoteStatusId) {
    if (!createTweetRequestHasQuote(postData, opts.requireQuoteStatusId)) {
      const dir = path.join(os.tmpdir(), "clipsey-x-browser");
      await mkdir(dir, { recursive: true }).catch(() => undefined);
      const shot = path.join(dir, `x-browser-not-quote-${Date.now()}.png`);
      await page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
      throw new Error(
        `Posted as a plain tweet, not a quote of ${opts.requireQuoteStatusId}. Screenshot: ${shot}`,
      );
    }
  }

  // Request fired. Stop backup Post clicks, but do not mark the queue published yet.
  if (opts?.capture) opts.capture.seen = true;
  console.log("[x-browser] CreateTweet request seen — waiting for X response");

  // Prefer waitForResponse (more reliable than request.response() under load).
  let postId: string | null = null;
  try {
    const response = await Promise.race([
      page
        .waitForResponse(
          (res) => {
            try {
              return res.request().method() === "POST" && isCreateTweetUrl(res.url());
            } catch {
              return false;
            }
          },
          { timeout: 15_000 },
        )
        .catch(() => null),
      request.response().catch(() => null),
      page.waitForTimeout(12_000).then(() => null),
    ]);
    if (response) {
      const json = await response.json().catch(() => null);
      const rejected = createTweetErrorMessage(json);
      if (response.status() >= 400 || rejected) {
        rejectCreateTweet(
          opts?.capture,
          rejected || `CreateTweet failed (${response.status()})`,
        );
      }
      if (json) postId = extractTweetIdFromCreateResponse(json);
    }
  } catch (err) {
    if (opts?.capture?.rejected) throw err;
    if (err instanceof Error && !/Unexpected token|JSON|Timeout/i.test(err.message)) throw err;
    console.warn(
      "[x-browser] CreateTweet request seen but response parse slow/failed — treating as posted",
      err instanceof Error ? err.message : err,
    );
  }

  if (opts?.capture) opts.capture.postId = postId;
  // Leave PUBLISHING only after X accepted, or after a response we could not read.
  // An explicit rejection throws above and never marks the queue published.
  await Promise.resolve(
    opts?.onCreateTweet?.({ postId, phase: postId ? "response" : "request" }),
  ).catch((err) => {
    console.warn(
      "[x-browser] onCreateTweet failed",
      err instanceof Error ? err.message : err,
    );
  });

  console.log(
    `[x-browser] publish confirmed via CreateTweet request${postId ? ` id=${postId}` : ""}${
      opts?.requireQuoteStatusId ? ` quoteOf=${opts.requireQuoteStatusId}` : ""
    } (draft snip: ${draftSnippet.slice(0, 40)})`,
  );
  return postId;
}

/** Minimal DOM shape for page.evaluate — keeps this package Node-typed (no DOM lib). */
type DocumentLike = {
  body: { innerHTML: string; textContent: string | null };
  querySelector: (sel: string) => ElementLike | null;
  querySelectorAll: (sel: string) => ArrayLike<ElementLike>;
};
type ElementLike = {
  textContent: string | null;
  offsetParent: unknown;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  querySelector: (sel: string) => ElementLike | null;
  querySelectorAll: (sel: string) => ArrayLike<ElementLike>;
};

function quoteCardPresentInDom(statusId: string): boolean {
  const doc = (globalThis as unknown as { document: DocumentLike }).document;
  const attachments = doc.querySelector('[data-testid="attachments"]');
  if (attachments) {
    const hrefs = Array.from(attachments.querySelectorAll("a[href]")).map(
      (a) => a.getAttribute("href") || "",
    );
    if (hrefs.some((h) => h.includes(`/status/${statusId}`))) return true;
    if (attachments.querySelector('[data-testid="quoteVideoSlot"]')) return true;
    if (attachments.querySelector('[data-testid="videoComponent"]')) return true;
    if (attachments.querySelector('img, video, [data-testid="tweetPhoto"]')) return true;
    // Any attachment strip while compose is open ≈ quote card (CreateTweet verifies id).
    if ((attachments.textContent || "").trim().length > 0) return true;
    if (attachments.querySelectorAll("div").length > 0) return true;
  }
  const dialogs = Array.from(doc.querySelectorAll('[role="dialog"], [aria-modal="true"]'));
  for (const dialog of dialogs) {
    const hrefs = Array.from(dialog.querySelectorAll("a[href]")).map(
      (a) => a.getAttribute("href") || "",
    );
    if (hrefs.some((h) => h.includes(`/status/${statusId}`))) return true;
  }
  return false;
}

/**
 * Real quote composer shows attachments / quoteVideoSlot linked to the status.
 * Note: compose/post?url= only pastes a bare URL — that is NOT a quote.
 * Soft mode: don't fail the publish — CreateTweet quote_tweet_id is the hard check.
 */
async function assertQuoteCardAttached(
  page: Page,
  statusId: string,
  opts?: { soft?: boolean; timeoutMs?: number },
) {
  const timeout = opts?.timeoutMs ?? (opts?.soft ? 5_000 : 15_000);
  try {
    await page.waitForFunction(quoteCardPresentInDom, statusId, { timeout });
  } catch (err) {
    const hasStrip = (await page.locator('[data-testid="attachments"]').count()) > 0;
    if (hasStrip) {
      console.warn(
        `[x-browser] quote card assert loose-pass (attachments present, id=${statusId})`,
      );
      return;
    }
    if (opts?.soft) {
      const diag = await pageDiag(page);
      console.warn(
        `[x-browser] quote card soft-assert failed — continuing; CreateTweet will verify. ${diag}`,
      );
      return;
    }
    const diag = await pageDiag(page);
    throw new Error(
      `Quote card missing for ${statusId}. ${err instanceof Error ? err.message : String(err)}. ${diag}`,
    );
  }
}

async function pageDiag(page: Page): Promise<string> {
  const url = page.url();
  const title = await page.title().catch(() => "");
  const snip = await page
    .evaluate(() => {
      const doc = (globalThis as unknown as { document: DocumentLike }).document;
      return (doc?.body?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 240);
    })
    .catch(() => "");
  return `url=${url} title="${title}" body="${snip}"`;
}

async function assertSessionAlive(page: Page) {
  const landed = page.url();
  if (/\/login|\/i\/flow\/login/i.test(landed)) {
    throw new Error("X cookie session expired — re-export X_COOKIES from a logged-in browser");
  }
  const body = await page
    .evaluate(() => {
      const doc = (globalThis as unknown as { document: DocumentLike }).document;
      return (doc?.body?.textContent || "").slice(0, 800);
    })
    .catch(() => "");
  if (/Something went wrong\. Try reloading|Rate limit exceeded|This page is down/i.test(body)) {
    throw new Error(`X soft-block page: ${body.replace(/\s+/g, " ").slice(0, 160)}`);
  }
  if (/Sign in to X|Log in to X|Create your account/i.test(body) && !/HomeTimeline|primaryColumn/i.test(body)) {
    // Guest interstitial often still lets status pages render; only fail hard on pure login shells.
    if (/\/i\/flow\//i.test(landed) || body.length < 400) {
      throw new Error("X cookie session expired or challenged — re-export X_COOKIES (match sticky proxy IP)");
    }
  }
}

/** Close common guest/login sheets so the status tweet can paint. */
async function dismissGuestSheets(page: Page) {
  const close = page.locator(
    '[data-testid="app-bar-close"], [aria-label="Close"], [data-testid="xMigrationBottomBar"] [role="button"]',
  );
  if (await close.count()) {
    await close.first().click({ timeout: 2_000 }).catch(() => undefined);
    await page.waitForTimeout(300);
  }
  await dismissBlockingLayers(page);
}

/**
 * X through a residential proxy often stalls on waitUntil=domcontentloaded (SPA never
 * settles). Prefer commit + a concrete selector, with one retry + diagnostics.
 */
async function gotoX(page: Page, url: string, ready: { selector: string; timeoutMs?: number }) {
  // Keep short — hung proxies were burning 5+ minutes at the UI 80% stage.
  const navTimeout = Number(process.env.X_BROWSER_NAV_TIMEOUT_MS) || 25_000;
  const readyTimeout = ready.timeoutMs ?? 35_000;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await page.goto(url, { waitUntil: "commit", timeout: navTimeout });
      if (/chrome-error:\/\//i.test(page.url())) {
        throw new Error(`page.goto landed on chrome-error (${page.url()})`);
      }
      await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => undefined);
      await assertSessionAlive(page);
      await dismissGuestSheets(page);
      // primaryColumn paints before individual tweet articles through slow proxies.
      await page
        .locator('[data-testid="primaryColumn"], [data-testid="error-detail"], article[data-testid="tweet"], article')
        .first()
        .waitFor({ state: "visible", timeout: Math.min(readyTimeout, 20_000) })
        .catch(() => undefined);
      await dismissGuestSheets(page);
      await page.locator(ready.selector).first().waitFor({
        state: "visible",
        timeout: readyTimeout,
      });
      return;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (/cookie session expired|soft-block/i.test(msg)) throw err;
      // Tunnel failures won't succeed on retry — bail this browser session immediately.
      if (isProxyTunnelError(err) && /ERR_TUNNEL|ERR_PROXY|ERR_INVALID_AUTH_CREDENTIALS|chrome-error/i.test(msg)) {
        const diag = await pageDiag(page);
        throw new Error(
          `Timed out loading X (${url}). Proxy/session may be stuck. Last error: ${msg}. ${diag}`,
        );
      }
      const diag = await pageDiag(page);
      console.warn(`[x-browser] goto attempt ${attempt} failed for ${url}: ${msg} | ${diag}`);
      if (attempt < 2) {
        await page.waitForTimeout(1_000);
      }
    }
  }
  const detail = lastErr instanceof Error ? lastErr.message : String(lastErr);
  const diag = await pageDiag(page);
  throw new Error(
    `Timed out loading X (${url}). Proxy/session may be stuck. Last error: ${detail}. ${diag}`,
  );
}

async function clickReplyButton(page: Page) {
  const replyBtn = page
    .locator(
      'article[data-testid="tweet"] [data-testid="reply"], article[data-testid="tweet"] button[aria-label$="Reply"], article button[aria-label$="Reply"]',
    )
    .first();
  try {
    await replyBtn.click({ timeout: 5_000 });
    console.log("[x-browser] reply: clicked via locator");
    return;
  } catch {
    // Fall through to a DOM click if the real pointer click misses.
  }
  const clicked = await withHardDeadline(
    page.evaluate(() => {
      const doc = (globalThis as unknown as { document: DocumentLike }).document;
      const article = doc.querySelector('article[data-testid="tweet"]') || doc.querySelector("article");
      const root = article || doc;
      const btn =
        root.querySelector('[data-testid="reply"]') ||
        Array.from(root.querySelectorAll("button")).find((el) =>
          /(?:^|\.\s*)reply$/i.test(el.getAttribute("aria-label") || ""),
        );
      if (!btn) return false;
      (btn as { click?: () => void }).click?.();
      return true;
    }),
    3_000,
    false,
  );
  if (clicked) {
    console.log("[x-browser] reply: clicked via evaluate");
    return;
  }
  await replyBtn.click({ force: true, timeout: 8_000 });
  console.log("[x-browser] reply: force-clicked via locator");
}

async function publishReply(
  page: Page,
  targetUrl: string,
  text: string,
  opts?: { onCreateTweet?: XBrowserCreateTweetHook; capture?: CreateTweetCapture },
): Promise<string | null> {
  console.log("[x-browser] reply: loading status");
  await gotoX(page, targetUrl, { selector: TWEET_ARTICLE_SEL });
  await withHardDeadline(dismissBlockingLayers(page).then(() => true), 2_000, true);
  const article = page.locator(TWEET_ARTICLE_SEL).first();
  await withHardDeadline(
    article.waitFor({ state: "visible", timeout: 15_000 }).then(() => true),
    16_000,
    false,
  );
  console.log("[x-browser] reply: opening reply composer");
  await clickReplyButton(page);
  let dialogOpen = await waitForDialogComposer(page, 4_000);
  if (!dialogOpen) {
    console.warn("[x-browser] reply: dialog did not open — clicking Reply again");
    await clickReplyButton(page);
    dialogOpen = await waitForDialogComposer(page, 4_000);
  }
  if (dialogOpen) {
    console.log("[x-browser] reply: dialog composer visible");
  } else if (await composerVisibleSafe(page, false)) {
    // New X status pages already show an inline "Post your reply" box. Use it
    // when the Reply click does not open a modal.
    console.warn("[x-browser] reply: using inline status composer");
    await page
      .locator('textarea[aria-label="Post your reply"]')
      .first()
      .click({ force: true, timeout: 4_000 })
      .catch(() => undefined);
  } else {
    await waitForComposer(page, 4_000, {
      requireDialog: false,
      visionGoal:
        "Reply on this X status page. If a reply modal is open, focus its text box. If no modal opened, click the visible Post your reply field. Do not treat the page as done until a reply text box is ready.",
    });
  }
  await sleep(300);
  // Do not Escape here — that closes the reply composer.
  await fillComposer(page, text);
  const pending = waitPosted(page, text, {
    onCreateTweet: opts?.onCreateTweet,
    capture: opts?.capture,
  });
  await Promise.race([
    clickPost(page, opts?.capture),
    pending.then(
      () => undefined,
      () => undefined,
    ),
  ]);
  return pending;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** Race a Playwright op against a real timer — page.waitFor* can hang across X SPA nav. */
function withHardDeadline<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    sleep(ms).then(() => fallback),
  ]);
}

async function composerVisibleSafe(page: Page, requireDialog = false): Promise<boolean> {
  // Pure evaluate + hard deadline — never locator.waitFor/isVisible across Quote SPA nav.
  // When a dialog is open, ignore the background inline reply box behind the mask.
  return withHardDeadline(
    page.evaluate((dlgOnly) => {
      const doc = (globalThis as unknown as { document: DocumentLike }).document;
      const dialogBox = (doc.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"]') ||
        doc.querySelector('[role="dialog"] textarea[aria-label="Post your reply"]') ||
        doc.querySelector('[role="dialog"] textarea[aria-label="Add a comment"]') ||
        doc.querySelector('[role="dialog"] textarea') ||
        doc.querySelector('[role="dialog"] [role="textbox"]')) as
        | (ElementLike & {
            getBoundingClientRect?: () => { width: number; height: number };
            offsetParent?: unknown;
          })
        | null;
      if (dialogBox) {
        try {
          const r = dialogBox.getBoundingClientRect?.();
          if (r) return r.width > 2 && r.height > 2;
        } catch {
          // ignore
        }
        if (dialogBox.offsetParent != null) return true;
      }
      if (dlgOnly || doc.querySelector('[role="dialog"]')) return false;
      const inline = (doc.querySelector('[data-testid="tweetTextarea_0"]') ||
        doc.querySelector('textarea[aria-label="Post your reply"]') ||
        doc.querySelector('textarea[aria-label*="Post text"]') ||
        doc.querySelector('[role="textbox"][contenteditable="true"]')) as
        | (ElementLike & {
            getBoundingClientRect?: () => { width: number; height: number };
            offsetParent?: unknown;
          })
        | null;
      if (!inline) return false;
      try {
        const r = inline.getBoundingClientRect?.();
        if (r) return r.width > 2 && r.height > 2;
      } catch {
        // ignore
      }
      return inline.offsetParent != null;
    }, requireDialog),
    1_500,
    false,
  );
}

async function waitForDialogComposer(page: Page, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await composerVisibleSafe(page, true)) return true;
    await sleep(200);
  }
  return composerVisibleSafe(page, true);
}

/** Wait for the canonical X composer (fillComposer/clickPost depend on this testid). */
async function waitForComposer(
  page: Page,
  timeoutMs = 30_000,
  opts?: { visionGoal?: string; requireDialog?: boolean },
) {
  const requireDialog = Boolean(opts?.requireDialog);
  // NEVER call dismissGuestSheets / Escape / app-bar-close here — that closes the quote/reply modal!
  await withHardDeadline(assertSessionAlive(page).then(() => true), 2_000, true);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await composerVisibleSafe(page, requireDialog)) {
      return activeComposerLocator(page);
    }
    await sleep(250);
  }

  if (opts?.visionGoal && xBrowserVisionConfigured()) {
    console.warn("[x-browser] composer timeout — trying vision assist");
    await visionRecoverComposer(page, opts.visionGoal, 4, { requireDialog });
    if (await composerVisibleSafe(page, requireDialog) || (await composerVisibleSafe(page, false))) {
      return activeComposerLocator(page);
    }
  }

  const diag = await withHardDeadline(pageDiag(page), 3_000, "diag-timeout");
  throw new Error(`Composer textarea never appeared (${timeoutMs}ms). ${diag}`);
}

/**
 * Last resort: fire-and-forget compose?attachment_url — never await hanging page.goto.
 * Railway Chromium often never reaches waitUntil=commit for /compose/post.
 */
async function openQuoteComposerViaAttachmentUrl(page: Page, statusId: string) {
  const attachment = encodeURIComponent(`https://x.com/i/status/${statusId}`);
  const url = `https://x.com/compose/post?attachment_url=${attachment}`;
  console.log(`[x-browser] quote via attachment_url (no await goto) → ${url}`);
  await withHardDeadline(dismissBlockingLayers(page).then(() => true), 2_000, true);
  void page.goto(url, { waitUntil: "commit", timeout: 15_000 }).catch((err) => {
    console.warn(
      "[x-browser] attachment_url goto:",
      err instanceof Error ? err.message : err,
    );
  });
  const until = Date.now() + 12_000;
  while (Date.now() < until) {
    if (await composerVisibleSafe(page)) {
      console.log("[x-browser] attachment_url: composer appeared");
      await assertQuoteCardAttached(page, statusId, { soft: true, timeoutMs: 5_000 });
      return;
    }
    await sleep(350);
  }
  await waitForComposer(page, 1_500, {
    visionGoal:
      "Open the quote composer for this tweet. Prefer Quote from the repost menu, or the compose text box if already open.",
  });
  await assertQuoteCardAttached(page, statusId, { soft: true, timeoutMs: 5_000 });
}

async function clickRetweetButton(page: Page) {
  // A DOM click can report success without opening the Repost/Quote menu.
  const repost = page
    .locator(
      'article[data-testid="tweet"] [data-testid="retweet"], article[data-testid="tweet"] [data-testid="unretweet"], article button[aria-label*="Repost"], article button[aria-label*="repost"]',
    )
    .first();
  try {
    await repost.click({ timeout: 4_000 });
    console.log("[x-browser] quote: retweet clicked via locator");
    return;
  } catch {
    // Fall through to a forced click if the normal pointer click misses.
  }
  try {
    await repost.click({ force: true, timeout: 4_000 });
    console.log("[x-browser] quote: retweet force-clicked via locator");
    return;
  } catch {
    // Last resort: DOM click.
  }
  const clicked = await withHardDeadline(
    page.evaluate(() => {
      const doc = (globalThis as unknown as { document: DocumentLike }).document;
      const article = doc.querySelector('article[data-testid="tweet"]') || doc.querySelector("article");
      const root = article || doc;
      const btn =
        root.querySelector('[data-testid="retweet"]') ||
        root.querySelector('[data-testid="unretweet"]') ||
        Array.from(root.querySelectorAll("button")).find((el) =>
          /repost|retweet/i.test(el.getAttribute("aria-label") || ""),
        );
      if (!btn) return false;
      (btn as { click?: () => void }).click?.();
      return true;
    }),
    3_000,
    false,
  );
  if (!clicked) throw new Error("Repost button never appeared");
  console.log("[x-browser] quote: retweet clicked via evaluate");
}

async function clickQuoteMenuItem(page: Page) {
  const candidates = [
    page.getByRole("menuitem", { name: /^Quote$/i }),
    page.locator('[role="menuitem"]').filter({ hasText: /^Quote$/i }),
    page.locator('[data-testid="Dropdown"] [role="menuitem"]').filter({ hasText: /quote/i }),
  ];
  for (const loc of candidates) {
    const item = loc.first();
    if (!(await item.isVisible().catch(() => false))) continue;
    try {
      await item.click({ timeout: 4_000 });
      console.log("[x-browser] quote: clicked menuitem via locator");
      return;
    } catch {
      await item.click({ force: true, timeout: 3_000 }).catch(() => undefined);
      console.log("[x-browser] quote: force-clicked menuitem via locator");
      return;
    }
  }

  const clicked = await page.evaluate(() => {
    const doc = (globalThis as unknown as { document: DocumentLike }).document;
    const items = Array.from(doc.querySelectorAll('[role="menuitem"]'));
    for (const item of items) {
      const text = (item.textContent || "").replace(/\s+/g, " ").trim();
      if (/quote/i.test(text) && !/undo/i.test(text)) {
        (item as { click?: () => void }).click?.();
        return text || "quote";
      }
    }
    return null;
  });
  if (clicked) {
    console.log(`[x-browser] quote: clicked menuitem via evaluate ("${clicked}")`);
    return;
  }
  const diag = await pageDiag(page);
  const menuText = await page
    .evaluate(() => {
      const doc = (globalThis as unknown as { document: DocumentLike }).document;
      return Array.from(doc.querySelectorAll('[role="menuitem"]'))
        .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .join(" | ");
    })
    .catch(() => "");
  throw new Error(`Quote menuitem never appeared. menu=[${menuText}] ${diag}`);
}

async function openQuoteComposerViaRetweetMenu(page: Page, targetUrl: string, statusId: string) {
  console.log("[x-browser] quote: loading status for Retweet→Quote");
  await gotoX(page, targetUrl, { selector: TWEET_ARTICLE_SEL });
  await withHardDeadline(dismissBlockingLayers(page).then(() => true), 2_000, true);
  const article = page.locator(TWEET_ARTICLE_SEL).first();
  await withHardDeadline(
    article.waitFor({ state: "visible", timeout: 15_000 }).then(() => true),
    16_000,
    false,
  );

  console.log("[x-browser] quote: opening retweet menu");
  await clickRetweetButton(page);
  await sleep(500);
  // Menu may take a moment — don't hang on waitFor.
  const menuOpen = async () =>
    withHardDeadline(
      page.evaluate(() => {
        const doc = (globalThis as unknown as { document: DocumentLike }).document;
        return doc.querySelectorAll('[role="menuitem"]').length > 0;
      }),
      1_000,
      false,
    );
  const menuUntil = Date.now() + 5_000;
  while (Date.now() < menuUntil) {
    if (await menuOpen()) break;
    await sleep(200);
  }
  if (!(await menuOpen())) {
    console.warn("[x-browser] quote: Repost menu did not open — clicking Repost again");
    await clickRetweetButton(page);
    const retryUntil = Date.now() + 4_000;
    while (Date.now() < retryUntil) {
      if (await menuOpen()) break;
      await sleep(200);
    }
  }
  await clickQuoteMenuItem(page);
  console.log("[x-browser] quote: Quote clicked — probing dialog composer");
  let foundDuringProbe = false;
  const probeUntil = Date.now() + 10_000;
  while (Date.now() < probeUntil) {
    if (await composerVisibleSafe(page, true)) {
      console.log("[x-browser] quote: dialog composer visible during probe");
      foundDuringProbe = true;
      break;
    }
    await sleep(250);
  }
  if (!foundDuringProbe) {
    console.log("[x-browser] quote: dialog composer not up — vision next");
    await waitForComposer(page, 2_000, {
      requireDialog: true,
      visionGoal:
        "We are on an X status page trying to quote it. Open the quote composer: click Repost/Retweet if needed, then Quote, then ensure the text box is focused. If composer is already open, action=done.",
    });
  }
  const hasStrip = await withHardDeadline(
    page
      .locator('[data-testid="attachments"]')
      .first()
      .isVisible()
      .catch(() => false),
    2_000,
    false,
  );
  if (!hasStrip) {
    console.warn(
      "[x-browser] quote: no attachments strip (text-only quote?) — continuing; CreateTweet will verify",
    );
  }
  await assertQuoteCardAttached(page, statusId, { soft: true, timeoutMs: 5_000 });
}

async function openQuoteComposerViaQuoteId(page: Page, statusId: string) {
  const url = `https://x.com/compose/post?quote_tweet_id=${statusId}`;
  console.log(`[x-browser] quote via quote_tweet_id (no await goto) → ${url}`);
  void page.goto(url, { waitUntil: "commit", timeout: 15_000 }).catch((err) => {
    console.warn(
      "[x-browser] quote_tweet_id goto:",
      err instanceof Error ? err.message : err,
    );
  });
  const until = Date.now() + 12_000;
  while (Date.now() < until) {
    if (await composerVisibleSafe(page, true)) {
      console.log("[x-browser] quote_tweet_id: dialog composer appeared");
      return;
    }
    await sleep(350);
  }
  throw new Error("Quote composer never opened");
}

async function openQuoteComposer(page: Page, targetUrl: string, statusId: string) {
  // Stay on the status page — /compose/post goto hangs on Railway (never reaches commit).
  try {
    await openQuoteComposerViaRetweetMenu(page, targetUrl, statusId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/cookie session expired|soft-block/i.test(msg)) throw err;
    console.warn(`[x-browser] Retweet→Quote failed (${msg}) — vision on status page`);
    // Re-load status if we somehow left; avoid hanging compose goto.
    if (!/status\//i.test(page.url())) {
      await gotoX(page, targetUrl, { selector: TWEET_ARTICLE_SEL });
    }
    await waitForComposer(page, 1_000, {
      requireDialog: true,
      visionGoal:
        "Quote this tweet. Click the Repost button, then Quote, and open the quote dialog text box. Do not use the inline reply box.",
    }).catch(() => undefined);
    if (!(await composerVisibleSafe(page, true))) {
      console.warn("[x-browser] vision on status failed — trying quote compose URL");
      await openQuoteComposerViaQuoteId(page, statusId);
    } else {
      await assertQuoteCardAttached(page, statusId, { soft: true, timeoutMs: 5_000 });
    }
  }
}

async function publishQuote(
  page: Page,
  targetUrl: string,
  text: string,
  opts?: { onCreateTweet?: XBrowserCreateTweetHook; capture?: CreateTweetCapture },
): Promise<string | null> {
  const statusId = statusIdFromUrl(targetUrl);
  if (!statusId) throw new Error(`Could not parse status id from ${targetUrl}`);

  await openQuoteComposer(page, targetUrl, statusId);
  if (!(await composerVisibleSafe(page, true))) {
    throw new Error("Quote composer dialog never opened — refusing to post a reply instead");
  }
  await fillComposer(page, text);
  // Soft re-check — CreateTweet quote_tweet_id / attachment_url is authoritative.
  await assertQuoteCardAttached(page, statusId, { soft: true });
  const pending = waitPosted(page, text, {
    requireQuoteStatusId: statusId,
    onCreateTweet: opts?.onCreateTweet,
    capture: opts?.capture,
  });
  if ((await page.locator(DIALOG_TEXTAREA_SEL).count().catch(() => 0)) === 0) {
    throw new Error("Quote dialog closed before Post — refusing to click the reply button");
  }
  await Promise.race([
    clickPost(page, opts?.capture),
    pending.then(
      () => undefined,
      () => undefined,
    ),
  ]);
  return pending;
}

async function runBrowserPublish(input: {
  kind: XBrowserPublishKind;
  text: string;
  targetUrl: string;
  cookies: Cookie[];
  proxy: PlaywrightProxy | null;
  onCreateTweet?: XBrowserCreateTweetHook;
  capture?: CreateTweetCapture;
  onBrowser?: (browser: Browser | null) => void;
}): Promise<{ postId: string | null; via: "browser" }> {
  const headless = process.env.X_BROWSER_HEADLESS !== "0";
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  try {
    console.log(`[x-browser] launching chromium (${input.kind})`);
    browser = await chromium.launch({
      // Default headless shell is getting a blank 403 from X. Full Chromium still loads the session.
      channel: process.env.X_BROWSER_CHANNEL?.trim() || "chromium",
      headless,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-extensions",
        "--disable-background-networking",
        "--mute-audio",
        "--no-first-run",
        "--js-flags=--max-old-space-size=384",
      ],
      ...(input.proxy ? { proxy: input.proxy } : {}),
    });
    input.onBrowser?.(browser);
    context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      reducedMotion: "reduce",
      userAgent:
        process.env.X_BROWSER_UA?.trim() ||
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      locale: "en-US",
      timezoneId: process.env.X_BROWSER_TZ?.trim() || "America/New_York",
    });
    // Block auto-playing HD video, heavy tweet media & analytics — on Railway's
    // constrained container, dual video players (status + quote card) OOM-crashed Chromium
    // to about:blank. Keep fonts allowed so document.fonts.ready / screenshots never stall.
    await context.route("**/*", (route) => {
      const req = route.request();
      const type = req.resourceType();
      const url = req.url();
      if (
        type === "media" ||
        /video\.twimg\.com/i.test(url) ||
        /pbs\.twimg\.com\/(ext_tw_video_thumb|amplify_video_thumb|media|profile_images|profile_banners)/i.test(
          url,
        ) ||
        /analytics\.twitter\.com|\/1\.1\/jot\//i.test(url)
      ) {
        return route.abort();
      }
      return route.continue();
    });
    await context.addInitScript(() => {
      try {
        const nav = (globalThis as unknown as { navigator: object }).navigator;
        Object.defineProperty(nav, "webdriver", { get: () => undefined });
      } catch {
        // ignore
      }
    });
    await context.addCookies(input.cookies);
    const page = await context.newPage();
    page.on("crash", () => {
      console.error("[x-browser] CRITICAL: Chromium page crashed (OOM/renderer crash)");
    });

    // Prefer stable /i/status/:id — same tweet, fewer handle redirects.
    const targetUrl = input.targetUrl.replace(
      /https?:\/\/(x|twitter)\.com\/[^/]+\/status\/(\d+)/i,
      "https://x.com/i/status/$2",
    );

    console.log(
      `[x-browser] ${input.kind} via ${proxyLogLabel(input.proxy)} → ${targetUrl}${
        xBrowserVisionConfigured() ? " · vision=on" : " · vision=off"
      }`,
    );

    const hookOpts = { onCreateTweet: input.onCreateTweet, capture: input.capture };
    const postId =
      input.kind === "reply"
        ? await publishReply(page, targetUrl, input.text, hookOpts)
        : await publishQuote(page, targetUrl, input.text, hookOpts);

    return { postId, via: "browser" as const };
  } finally {
    input.onBrowser?.(null);
    await withHardDeadline(context?.close().then(() => true) ?? Promise.resolve(true), 4_000, true);
    await withHardDeadline(browser?.close().then(() => true) ?? Promise.resolve(true), 4_000, true);
  }
}

/**
 * Publish reply/quote through a logged-in x.com browser session (cookie jar).
 * Used when self-serve X API blocks cold engagement.
 */
export async function publishXViaBrowser(input: {
  kind: XBrowserPublishKind;
  text: string;
  targetUrl: string;
  /** Fired as soon as CreateTweet is observed — use to clear PUBLISHING in DB early. */
  onCreateTweet?: XBrowserCreateTweetHook;
}): Promise<{ postId: string | null; via: "browser" }> {
  const text = input.text.trim();
  if (!text) throw new Error("draft text required for browser reply/quote");
  if (!input.targetUrl.trim()) throw new Error("targetUrl required for browser reply/quote");

  // With media/video blocking, publishes take ~8–25s; fail fast if anything stalls.
  const budgetMs = Number(process.env.X_BROWSER_PUBLISH_TIMEOUT_MS) || 120_000;
  const capture: CreateTweetCapture = { seen: false, postId: null };

  return withPublishLock(async () => {
    const cookies = await loadXCookieJar();
    const attempts = browserProxyAttempts();
    let lastErr: unknown;
    let activeBrowser: Browser | null = null;

    const run = async () => {
      for (let i = 0; i < attempts.length; i++) {
        const proxy = attempts[i] ?? null;
        try {
          return await runBrowserPublish({
            kind: input.kind,
            text,
            targetUrl: input.targetUrl,
            cookies,
            proxy,
            onCreateTweet: input.onCreateTweet,
            capture,
            onBrowser: (b) => {
              activeBrowser = b;
            },
          });
        } catch (err) {
          lastErr = err;
          const canFallback = i < attempts.length - 1 && isProxyTunnelError(err);
          console.warn(
            `[x-browser] attempt via ${proxyLogLabel(proxy)} failed: ${
              err instanceof Error ? err.message : String(err)
            }${canFallback ? " — retrying next proxy mode" : ""}`,
          );
          if (!canFallback) throw err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    };

    try {
      return await withTimeout(
        run(),
        budgetMs,
        `Browser publish timed out after ${budgetMs}ms — if the post landed on X, use /MARK AS POSTED`,
      );
    } catch (err) {
      // Never leak a zombie Chromium process if the budget fires — kill it so the next publish has RAM.
      const leaked = activeBrowser as Browser | null;
      activeBrowser = null;
      if (leaked) {
        console.warn("[x-browser] force-closing browser after timeout/error");
        await withHardDeadline(leaked.close().then(() => true), 4_000, true);
      }
      // CreateTweet already fired — treat as success even if teardown/timeout raced.
      // An explicit X rejection (daily limit, auth) is a failed post, not a salvage.
      if (capture.rejected) throw err;
      if (capture.seen) {
        console.warn(
          `[x-browser] budget/error after CreateTweet — salvaging postId=${capture.postId ?? "null"}`,
          err instanceof Error ? err.message : err,
        );
        return { postId: capture.postId, via: "browser" as const };
      }
      throw err;
    }
  });
}
