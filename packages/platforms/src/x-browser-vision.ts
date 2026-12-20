import type { Page } from "playwright";

export type VisionAction = "click" | "escape" | "wait" | "done" | "abort";

export type VisionDecision = {
  see: string;
  action: VisionAction;
  /** Normalized viewport coords 0–1 (click only). */
  nx?: number;
  ny?: number;
  ms?: number;
};

function visionModel() {
  return (
    process.env.OPENAI_VISION_MODEL?.trim() ||
    process.env.OPENAI_MODEL?.trim() ||
    "gpt-6-luna"
  );
}

export function xBrowserVisionConfigured() {
  return Boolean(process.env.OPENAI_API_KEY?.trim()) && process.env.X_BROWSER_VISION !== "0";
}

function needsNoneEffort(model: string) {
  return /^gpt-6/i.test(model) || /^gpt-5/i.test(model);
}

async function captureFastJpegBase64(page: Page): Promise<{ b64: string; mime: string }> {
  // CDP Page.captureScreenshot bypasses Playwright's font/animation stability waits
  // that hang on Railway's headless Chromium.
  try {
    const cdp = await page.context().newCDPSession(page);
    try {
      const res = (await Promise.race([
        cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 65 }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("CDP screenshot timeout 6s")), 6_000),
        ),
      ])) as { data?: string };
      if (res?.data) return { b64: res.data, mime: "image/jpeg" };
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  } catch (err) {
    console.warn(
      "[x-browser-vision] CDP screenshot failed, falling back to page.screenshot:",
      err instanceof Error ? err.message : err,
    );
  }
  const png = await Promise.race([
    page.screenshot({ type: "jpeg", quality: 65, animations: "disabled", timeout: 8_000 }),
    new Promise<Buffer>((_, reject) =>
      setTimeout(() => reject(new Error("screenshot hard-timeout 8s")), 8_500),
    ),
  ]);
  return { b64: png.toString("base64"), mime: "image/jpeg" };
}

async function askVision(page: Page, goal: string): Promise<VisionDecision> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("OPENAI_API_KEY required for X browser vision assist");

  const viewport = page.viewportSize() ?? { width: 1280, height: 900 };
  console.log("[x-browser-vision] screenshot…");
  const { b64, mime } = await captureFastJpegBase64(page);
  const model = visionModel();
  console.log(`[x-browser-vision] asking ${model} (${Math.round(b64.length / 1024)}kb)…`);

  const system = `You help automate posting on x.com inside a Playwright browser.
Return ONLY compact JSON (no markdown):
{"see":"brief UI description","action":"click"|"escape"|"wait"|"done"|"abort","nx":0.0,"ny":0.0,"ms":400}

Rules:
- action=done only if the tweet/quote/reply composer text box is clearly visible and ready to type.
- action=click: set nx,ny as fractions of the viewport (0=left/top, 1=right/bottom) for the best next control (Quote, Repost/Retweet, Post/Reply button, Close, etc).
- Prefer the Quote option when a repost menu is open and the goal is to quote.
- Prefer Post/Reply when the composer already has draft text and the goal is to send.
- action=escape to dismiss a blocking sheet/menu that is in the way (not while typing a finished draft).
- action=wait if the UI is still loading (set ms 300-1500).
- action=abort if logged out, hard error, or impossible without human.
- Viewport is ${viewport.width}x${viewport.height}.`;

  const body: Record<string, unknown> = {
    model,
    max_completion_tokens: 180,
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content: [
          { type: "text", text: `Goal: ${goal}` },
          {
            type: "image_url",
            image_url: {
              url: `data:${mime};base64,${b64}`,
              detail: "low",
            },
          },
        ],
      },
    ],
  };
  if (needsNoneEffort(model)) {
    body.reasoning_effort = "none";
    body.temperature = 0.1;
  } else {
    body.temperature = 0.1;
  }

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  if (!res.ok) {
    throw new Error(json.error?.message || `Vision API HTTP ${res.status}`);
  }
  console.log("[x-browser-vision] model responded");
  const raw = json.choices?.[0]?.message?.content?.trim() || "";
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`Vision returned non-JSON: ${raw.slice(0, 160)}`);
  const parsed = JSON.parse(match[0]) as VisionDecision;
  const action = parsed.action;
  if (!["click", "escape", "wait", "done", "abort"].includes(action)) {
    throw new Error(`Vision bad action: ${action}`);
  }
  return {
    see: String(parsed.see || "").slice(0, 200),
    action,
    nx: typeof parsed.nx === "number" ? parsed.nx : undefined,
    ny: typeof parsed.ny === "number" ? parsed.ny : undefined,
    ms: typeof parsed.ms === "number" ? parsed.ms : undefined,
  };
}

async function applyDecision(page: Page, decision: VisionDecision) {
  const viewport = page.viewportSize() ?? { width: 1280, height: 900 };
  console.log(
    `[x-browser-vision] ${decision.action} — ${decision.see}${
      decision.action === "click" && decision.nx != null && decision.ny != null
        ? ` @ (${decision.nx.toFixed(3)}, ${decision.ny.toFixed(3)})`
        : ""
    }`,
  );
  switch (decision.action) {
    case "click": {
      const nx = Math.min(0.98, Math.max(0.02, decision.nx ?? 0.5));
      const ny = Math.min(0.98, Math.max(0.02, decision.ny ?? 0.5));
      const x = Math.round(nx * viewport.width);
      const y = Math.round(ny * viewport.height);
      await page.mouse.click(x, y);
      await page.waitForTimeout(450);
      return;
    }
    case "escape":
      await page.keyboard.press("Escape").catch(() => undefined);
      await page.waitForTimeout(300);
      return;
    case "wait":
      await page.waitForTimeout(Math.min(2_500, Math.max(200, decision.ms ?? 600)));
      return;
    case "done":
    case "abort":
      return;
  }
}

async function composerVisible(page: Page, requireDialog = false) {
  // Prefer modal composer inside [role="dialog"] so we ignore the inline reply box behind the mask.
  return Promise.race([
    page
      .evaluate((dlgOnly) => {
        const doc = (globalThis as unknown as { document: { querySelector: (s: string) => unknown } })
          .document;
        return Boolean(
          dlgOnly
            ? doc.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"]') ||
                doc.querySelector('[role="dialog"] textarea') ||
                doc.querySelector('[role="dialog"] [role="textbox"]')
            : doc.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"]') ||
                doc.querySelector('[data-testid="tweetTextarea_0"]') ||
                doc.querySelector('textarea[aria-label="Post your reply"]') ||
                doc.querySelector('textarea[aria-label="Add a comment"]') ||
                doc.querySelector('[role="dialog"] textarea') ||
                doc.querySelector('[role="textbox"][contenteditable="true"]'),
        );
      }, requireDialog)
      .catch(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_500)),
  ]);
}

/**
 * Screenshot → vision → click loop until composer is open (or steps exhausted).
 * Only used after deterministic selectors already failed.
 */
export async function visionRecoverComposer(
  page: Page,
  goal: string,
  maxSteps = 4,
  opts?: { requireDialog?: boolean },
) {
  if (!xBrowserVisionConfigured()) {
    throw new Error("Vision assist disabled or OPENAI_API_KEY missing on worker");
  }
  const requireDialog = Boolean(opts?.requireDialog);
  console.log(`[x-browser-vision] recover composer — ${goal}`);
  for (let step = 1; step <= maxSteps; step++) {
    if (await composerVisible(page, requireDialog)) {
      console.log(`[x-browser-vision] composer visible after step ${step - 1}`);
      return;
    }
    const decision = await askVision(
      page,
      `${goal}. Step ${step}/${maxSteps}. Open the quote/reply composer text box if it is not open yet.`,
    );
    if (decision.action === "abort") {
      throw new Error(`Vision abort: ${decision.see || "blocked"}`);
    }
    if (decision.action === "done") {
      if (await composerVisible(page, requireDialog)) return;
      // Model thought composer was open — keep trying.
      continue;
    }
    await applyDecision(page, decision);
  }
  if (await composerVisible(page, requireDialog)) return;
  throw new Error("Vision could not open the composer");
}

/**
 * After draft is filled — get Post/Reply clicked if deterministic click failed.
 */
export async function visionRecoverPostClick(page: Page, maxSteps = 3) {
  if (!xBrowserVisionConfigured()) {
    throw new Error("Vision assist disabled or OPENAI_API_KEY missing on worker");
  }
  console.log("[x-browser-vision] recover Post click");
  for (let step = 1; step <= maxSteps; step++) {
    const decision = await askVision(
      page,
      `Step ${step}/${maxSteps}. The draft is already typed. Click the Post or Reply button to send. If a menu is covering it, dismiss or click through. If already sent (composer closed / success toast), action=done.`,
    );
    if (decision.action === "abort") {
      throw new Error(`Vision abort on Post: ${decision.see || "blocked"}`);
    }
    if (decision.action === "done") return;
    await applyDecision(page, decision);
    // Composer closing is a good signal Post landed.
    if (!(await composerVisible(page))) return;
  }
}
