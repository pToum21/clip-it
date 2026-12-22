import { config as loadEnv } from "dotenv";
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTools } from "@clipsey/media";
import { failStaleInFlightJobs } from "@clipsey/agent";
import { runWorkerTick } from "./mentor-tick";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
process.env.CLIPSEY_ROOT = process.env.CLIPSEY_ROOT || repoRoot;
// Load repo-root env (X_COOKIES_FILE, DATABASE_URL, etc.) then local overrides.
loadEnv({ path: path.join(repoRoot, ".env") });
loadEnv({ path: path.join(repoRoot, "apps/web/.env.local") });
loadEnv({ path: path.join(repoRoot, "apps/worker/.env") });

/** Backup interval while the process stays awake (sleep still needs a wake trigger). */
const POLL_MS = Number(process.env.WATCH_POLL_MS ?? 3 * 60 * 60 * 1000);
const MODE = process.env.WORKER_MODE || "http"; // http | poll

async function startPotProvider() {
  const port = process.env.POT_PROVIDER_PORT?.trim() || "4416";
  const home =
    process.env.POT_PROVIDER_HOME?.trim() || "/opt/bgutil-ytdlp-pot-provider/server";
  const mainJs = path.join(home, "build", "main.js");
  try {
    await access(mainJs);
  } catch {
    console.warn(`[clipsey-worker] PO provider missing at ${mainJs} — YouTube may need cookies`);
    return;
  }

  console.log(`[clipsey-worker] starting PO token provider on 127.0.0.1:${port}`);
  const child = spawn("node", [mainJs, "--host", "127.0.0.1", "--port", port], {
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  });
  child.unref();
  await new Promise((r) => setTimeout(r, 1500));
}

function normalizeProxyEntry(entry: string): string {
  const raw = entry.trim();
  if (/^(?:https?|socks5h?):\/\//i.test(raw)) return raw;
  const parts = raw.split(":");
  if (parts.length >= 4) {
    return `http://${parts[2]}:${parts.slice(3).join(":")}@${parts[0]}:${parts[1]}`;
  }
  return raw;
}

/** Confirm Railway can reach X through the residential proxy. Does not post. */
async function probeBrowserProxy() {
  const entry =
    process.env.X_BROWSER_PROXY?.trim() ||
    process.env.MEDIA_PROXY?.trim() ||
    process.env.MEDIA_PROXY_POOL?.split(/[\n,]/)[0]?.trim();
  if (!entry) return;
  const proxy = normalizeProxyEntry(entry);
  const started = Date.now();
  try {
    const child = spawn(
      "curl",
      ["-sS", "-m", "20", "-o", "/dev/null", "-w", "%{http_code}", "-x", proxy, "-A", "Mozilla/5.0", "https://x.com/"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const code: number = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status) => resolve(status ?? 1));
    });
    const http = stdout.trim() || "none";
    if (code === 0 && /^[23]/.test(http)) {
      console.log(`[clipsey-worker] browser proxy probe ok http=${http} ms=${Date.now() - started}`);
    } else {
      console.warn(
        `[clipsey-worker] browser proxy probe failed exit=${code} http=${http} ms=${Date.now() - started} ${stderr.replace(/\/\/[^@\s]+@/g, "//***@").replace(/\s+/g, " ").slice(0, 160)}`,
      );
    }
  } catch (err) {
    console.warn(
      "[clipsey-worker] browser proxy probe error",
      err instanceof Error ? err.message : err,
    );
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  await startPotProvider();
  await assertTools();
  const proxyConfigured = Boolean(
    process.env.MEDIA_PROXY_POOL?.trim() ||
      process.env.MEDIA_PROXY?.trim() ||
      process.env.YOUTUBE_PROXY?.trim(),
  );
  console.log(
    proxyConfigured
      ? "[clipsey-worker] media proxy ON — downloads and quote/reply browser use residential exit"
      : "[clipsey-worker] media proxy OFF — social fetches use Railway IP (bot-check risk)",
  );
  if (proxyConfigured && process.env.X_BROWSER_USE_PROXY !== "0") {
    void probeBrowserProxy();
  }
  const cleared = await failStaleInFlightJobs();
  if (cleared > 0) {
    console.log(`[clipsey-worker] cleared ${cleared} stale in-flight job(s)`);
  }

  // Bind HTTP before any heavy tick so Railway healthchecks pass.
  if (MODE !== "poll") {
    await import("./server");
  }

  // Short boot delay only — do NOT wait 60s (Railway can sleep again and kill the timer).
  const FIRST_TICK_MS = Number(process.env.MENTOR_FIRST_TICK_MS ?? 5_000);
  console.log(
    `[clipsey-worker] first mentor-observe in ${FIRST_TICK_MS}ms, then every ${POLL_MS}ms (mode=${MODE})`,
  );
  setInterval(() => {
    void runWorkerTick({ reason: "interval" });
  }, POLL_MS);
  setTimeout(() => {
    void runWorkerTick({ reason: "boot" });
  }, FIRST_TICK_MS);

  if (MODE === "poll") {
    console.log("[clipsey-worker] poll mode — tick loop only (no HTTP server)");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
