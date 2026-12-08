import "dotenv/config";
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTools } from "@clipsey/media";
import {
  failStaleInFlightJobs,
  processPendingJobs,
  reflectAllBrandBriefs,
  refreshPostSuggestions,
  runMentorObserveTick,
  runPerformanceBrainTick,
  runWatchCycle,
} from "@clipsey/agent";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
process.env.CLIPSEY_ROOT = process.env.CLIPSEY_ROOT || repoRoot;

/** Phase 1 default: every 30m (override with WATCH_POLL_MS). */
const POLL_MS = Number(process.env.WATCH_POLL_MS ?? 30 * 60 * 1000);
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
  // Brief boot window so the first yt-dlp call can reach it.
  await new Promise((r) => setTimeout(r, 1500));
}

async function tick() {
  console.log(`[clipsey-worker] scheduled tick @ ${new Date().toISOString()}`);
  try {
    // Phase 1 primary loop: X mentor observe (learn-only, no action queue).
    const mentor = await runMentorObserveTick({
      limit: Number(process.env.MENTOR_TIMELINE_LIMIT ?? 40),
    });
    if (mentor.accounts > 0) {
      console.log(
        `[clipsey-worker] mentor-observe accounts=${mentor.accounts} inserted=${mentor.inserted}`,
      );
    }

    // Legacy clip watch stays available but off by default during X mentor phase.
    if (process.env.CLIPSEY_ENABLE_CLIP_WATCH === "1") {
      const result = await runWatchCycle({
        limitPerSource: Number(process.env.LIMIT_PER_SOURCE ?? 20),
        repoRoot,
      });
      console.log(
        `[clipsey-worker] discovered=${result.discovered} jobs=${result.createdJobs} skippedLong=${result.skippedLong}`,
      );
      const pending = await processPendingJobs(5, repoRoot);
      if (pending > 0) console.log(`[clipsey-worker] processed pending=${pending}`);
    }

    const brain = await runPerformanceBrainTick();
    if (brain.sync.refreshed > 0 || brain.learning.labeled > 0) {
      console.log(
        `[clipsey-worker] brain metrics=${brain.sync.refreshed} labeled=${brain.learning.labeled}`,
      );
    }
    if (process.env.CLIPSEY_ENABLE_CLIP_WATCH === "1") {
      const suggestions = await refreshPostSuggestions();
      if (suggestions.updated > 0) {
        console.log(`[clipsey-worker] post suggestions=${suggestions.updated}`);
      }
      if (Math.random() < 0.05) {
        const brands = await reflectAllBrandBriefs();
        console.log(`[clipsey-worker] brand reflection accounts=${brands.length}`);
      }
    }
  } catch (err) {
    console.error("[clipsey-worker] cycle failed", err);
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
      ? "[clipsey-worker] media proxy ON — YouTube + X fetches use residential exit"
      : "[clipsey-worker] media proxy OFF — social fetches use Railway IP (bot-check risk)",
  );
  const cleared = await failStaleInFlightJobs();
  if (cleared > 0) {
    console.log(`[clipsey-worker] cleared ${cleared} stale in-flight job(s)`);
  }

  // HTTP control plane must bind BEFORE the first observe tick so Railway
  // healthchecks pass (mentor observe can take longer than the probe window).
  if (MODE !== "poll") {
    await import("./server");
  }

  // After a sleep-wake ping, wait ~1m so HTTP/health is settled before observe.
  const FIRST_TICK_MS = Number(process.env.MENTOR_FIRST_TICK_MS ?? 60_000);
  console.log(
    `[clipsey-worker] first mentor-observe in ${FIRST_TICK_MS}ms, then every ${POLL_MS}ms (mode=${MODE})`,
  );
  setInterval(() => {
    void tick();
  }, POLL_MS);
  // Do not block listen/health — wake ping returns, then this fires the job.
  setTimeout(() => {
    void tick();
  }, FIRST_TICK_MS);

  if (MODE === "poll") {
    console.log("[clipsey-worker] poll mode — tick loop only (no HTTP server)");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
