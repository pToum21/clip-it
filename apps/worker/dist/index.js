import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTools } from "@clipsey/media";
import { processPendingJobs, runWatchCycle } from "@clipsey/agent";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
process.env.CLIPSEY_ROOT = process.env.CLIPSEY_ROOT || repoRoot;
const POLL_MS = Number(process.env.WATCH_POLL_MS ?? 5 * 60 * 1000);
const MODE = process.env.WORKER_MODE || "http"; // http | poll
async function tick() {
    console.log(`[clipsey-worker] scheduled watch @ ${new Date().toISOString()}`);
    try {
        const result = await runWatchCycle({
            limitPerSource: Number(process.env.LIMIT_PER_SOURCE ?? 20),
            repoRoot,
        });
        console.log(`[clipsey-worker] discovered=${result.discovered} jobs=${result.createdJobs} skippedLong=${result.skippedLong}`);
        const pending = await processPendingJobs(5, repoRoot);
        if (pending > 0)
            console.log(`[clipsey-worker] processed pending=${pending}`);
    }
    catch (err) {
        console.error("[clipsey-worker] cycle failed", err);
    }
}
async function main() {
    if (!process.env.DATABASE_URL)
        throw new Error("DATABASE_URL is required");
    await assertTools();
    if (MODE === "poll") {
        console.log("[clipsey-worker] poll mode — scheduled YouTube watch cycles");
        await tick();
        setInterval(() => {
            void tick();
        }, POLL_MS);
        return;
    }
    // Default: HTTP control plane (used by hosted web via WORKER_URL)
    await import("./server");
}
main().catch((err) => {
    console.error(err);
    process.exit(1);
});
