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
      ? "[clipsey-worker] media proxy ON — YouTube + X fetches use residential exit"
      : "[clipsey-worker] media proxy OFF — social fetches use Railway IP (bot-check risk)",
  );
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
