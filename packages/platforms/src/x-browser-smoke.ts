/**
 * Local smoke test for X browser session publish.
 *
 * Usage (from repo root, with .env loaded):
 *   pnpm --filter @clipsey/platforms exec tsx src/x-browser-smoke.ts
 *   pnpm --filter @clipsey/platforms exec tsx src/x-browser-smoke.ts --quote "https://x.com/user/status/ID" "your draft"
 *   pnpm --filter @clipsey/platforms exec tsx src/x-browser-smoke.ts --reply "https://x.com/user/status/ID" "your draft"
 *
 * Requires X_COOKIES or X_COOKIES_FILE (Netscape jar with auth_token).
 * Defaults to headed browser so you can watch it (X_BROWSER_HEADLESS=0).
 */
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publishXViaBrowser, xBrowserPublishConfigured } from "./x-browser";

const here = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(here, "../../../.env") });
loadEnv({ path: path.resolve(here, "../../../apps/web/.env.local") });

async function main() {
  // Prefer watching the browser during local smoke tests.
  if (process.env.X_BROWSER_HEADLESS === undefined) {
    process.env.X_BROWSER_HEADLESS = "0";
  }

  if (!xBrowserPublishConfigured()) {
    console.error(
      [
        "Missing X session cookies.",
        "",
        "1. Log into x.com as the posting account in Chrome.",
        "2. Export Netscape cookies (extension like 'Get cookies.txt LOCALLY' or yt-dlp wiki method).",
        "3. Put them in repo-root .env as:",
        "   X_COOKIES=# Netscape HTTP Cookie File\\n.x.com\\tTRUE\\t/\\tTRUE\\t0\\tauth_token\\t...",
        "   or X_COOKIES_FILE=C:\\\\path\\\\to\\\\x-cookies.txt",
        "4. Confirm the jar contains auth_token and ct0.",
        "",
        "Then re-run this smoke test.",
      ].join("\n"),
    );
    process.exit(1);
  }

  const args = process.argv.slice(2);
  const mode = args[0];

  if (mode === "--quote" || mode === "--reply") {
    const targetUrl = args[1]?.trim();
    const text = args.slice(2).join(" ").trim();
    if (!targetUrl || !text) {
      console.error(`Usage: tsx src/x-browser-smoke.ts ${mode} <statusUrl> <draft text>`);
      process.exit(1);
    }
    console.log(`[smoke] ${mode.slice(2)} via browser → ${targetUrl}`);
    const result = await publishXViaBrowser({
      kind: mode === "--quote" ? "quote" : "reply",
      text,
      targetUrl,
    });
    console.log("[smoke] ok", result);
    return;
  }

  // Session-only check: open home with cookies, confirm not logged out.
  const { chromium } = await import("playwright");
  const { readFile } = await import("node:fs/promises");
  // Reuse publish path's cookie loading by doing a tiny home visit through publishXViaBrowser internals
  // is private — so we call chromium here after confirming config, by importing cookie load via a dry publish
  // against a noop. Simpler: just print configured and ask for --quote/--reply for full test.
  console.log(
    [
      "[smoke] X_COOKIES detected (auth_token present in env/file check).",
      "[smoke] Next: run a real quote/reply (posts live to X):",
      "",
      '  pnpm --filter @clipsey/platforms exec tsx src/x-browser-smoke.ts --quote "https://x.com/USER/status/ID" "draft text here"',
      "",
      "Or from the app: set WORKER_URL=http://localhost:8787, run pnpm dev:worker + pnpm dev,",
      "approve a quote, hit /POST LIVE (headed if X_BROWSER_HEADLESS=0 on the worker).",
    ].join("\n"),
  );

  // Quick login probe without posting.
  const browser = await chromium.launch({ headless: false });
  try {
    const context = await browser.newContext();
    // Load cookies the same way publish does — duplicate minimal parse via env file write path
    const { publishXViaBrowser: _p } = await import("./x-browser");
    void _p;
    const raw =
      process.env.X_COOKIES_FILE?.trim() ||
      process.env.X_COOKIES?.trim() ||
      process.env.TWITTER_COOKIES?.trim() ||
      "";
    let body = "";
    if (process.env.X_COOKIES_FILE?.trim()) {
      body = await readFile(process.env.X_COOKIES_FILE.trim(), "utf8");
    } else {
      body = raw.includes("\n") ? raw : raw.replace(/\\n/g, "\n");
    }
    const cookies = body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => {
        const p = line.split("\t");
        if (p.length < 7) return null;
        const domain = p[0];
        const d = domain.replace(/^\./, "").toLowerCase();
        if (!(d === "x.com" || d.endsWith(".x.com") || d === "twitter.com" || d.endsWith(".twitter.com"))) {
          return null;
        }
        return {
          name: p[5],
          value: p.slice(6).join("\t"),
          domain,
          path: p[2] || "/",
          expires: Number(p[4]) > 0 ? Number(p[4]) : -1,
          httpOnly: /auth_token|kdt|twid/i.test(p[5]),
          secure: true,
          sameSite: "None" as const,
        };
      })
      .filter(Boolean);
    await context.addCookies(cookies as never[]);
    const page = await context.newPage();
    // Prefer a light URL — /home often stalls past 60s through residential proxies.
    await page.goto("https://x.com", { waitUntil: "commit", timeout: 90_000 });
    await page.locator('a[href="/home"], [data-testid="AppTabBar_Home_Link"], [data-testid="SideNav_AccountSwitcher_Button"]').first().waitFor({
      state: "visible",
      timeout: 45_000,
    });
    console.log("[smoke] landed on", page.url());
    if (/login/i.test(page.url())) {
      console.error("[smoke] FAIL — redirected to login. Re-export fresh X_COOKIES.");
      process.exitCode = 1;
    } else {
      console.log("[smoke] PASS — session looks logged in. Close the browser window when done.");
      console.log("[smoke] Leaving browser open 20s…");
      await page.waitForTimeout(20_000);
    }
    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("[smoke] failed", err);
  process.exit(1);
});
