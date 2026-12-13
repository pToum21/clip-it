import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  processPendingJobs,
  reflectAllBrandBriefs,
  refreshPostSuggestions,
  runMentorObserveTick,
  runPerformanceBrainTick,
  runWatchCycle,
} from "@clipsey/agent";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

/** Minimum gap between wake-triggered observes (manual / force POST bypasses this). */
const MIN_WAKE_GAP_MS = Number(process.env.MENTOR_WAKE_GAP_MS ?? 2.5 * 60 * 60 * 1000);

type WorkerTickResult =
  | { ok: true; mentor: Awaited<ReturnType<typeof runMentorObserveTick>> }
  | { ok: false; skipped: "too_soon" };

let inFlight: Promise<WorkerTickResult> | null = null;
let lastStartedAt = 0;

export async function runWorkerTick(opts?: {
  force?: boolean;
  reason?: string;
}): Promise<WorkerTickResult> {
  const reason = opts?.reason ?? "tick";
  if (inFlight) {
    console.log(`[clipsey-worker] tick join (in flight) reason=${reason}`);
    return inFlight;
  }
  if (!opts?.force && Date.now() - lastStartedAt < MIN_WAKE_GAP_MS) {
    console.log(
      `[clipsey-worker] tick skipped (too soon) reason=${reason} gapMs=${MIN_WAKE_GAP_MS}`,
    );
    return { ok: false, skipped: "too_soon" };
  }

  lastStartedAt = Date.now();
  inFlight = (async (): Promise<WorkerTickResult> => {
    console.log(`[clipsey-worker] scheduled tick @ ${new Date().toISOString()} reason=${reason}`);
    try {
      const mentor = await runMentorObserveTick({
        limit: Number(process.env.MENTOR_TIMELINE_LIMIT ?? 40),
      });
      console.log(
        `[clipsey-worker] mentor-observe accounts=${mentor.accounts} inserted=${mentor.inserted} skippedKnown=${mentor.skippedKnown}`,
      );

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

      return { ok: true, mentor };
    } catch (err) {
      console.error("[clipsey-worker] cycle failed", err);
      throw err;
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}

/** Fire observe after a wake ping without blocking /health. */
export function scheduleWakeObserve(reason = "health_wake") {
  if (inFlight) {
    return { scheduled: false as const, reason: "in_flight" as const };
  }
  if (Date.now() - lastStartedAt < MIN_WAKE_GAP_MS) {
    return { scheduled: false as const, reason: "too_soon" as const };
  }
  // Defer so the HTTP response can flush before heavy work.
  setTimeout(() => {
    void runWorkerTick({ reason });
  }, Number(process.env.MENTOR_WAKE_DELAY_MS ?? 1500));
  return { scheduled: true as const, reason: "queued" as const };
}
