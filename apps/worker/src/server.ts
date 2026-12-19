import { config as loadEnv } from "dotenv";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTools } from "@clipsey/media";
import {
  getMentorObserveStatus,
  getWatchStatus,
  publishApprovedJob,
  reflectAllBrandBriefs,
  refreshPostSuggestions,
  runMentorObserveTick,
  runPerformanceBrainTick,
  startWatch,
  stopWatch,
} from "@clipsey/agent";
import { runWorkerTick, scheduleWakeObserve } from "./mentor-tick";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
process.env.CLIPSEY_ROOT = process.env.CLIPSEY_ROOT || repoRoot;
loadEnv({ path: path.join(repoRoot, ".env") });
loadEnv({ path: path.join(repoRoot, "apps/web/.env.local") });
loadEnv({ path: path.join(repoRoot, "apps/worker/.env") });

const PORT = Number(process.env.PORT || process.env.WORKER_PORT || 8787);

function authorize(req: http.IncomingMessage) {
  const required = process.env.WORKER_SHARED_SECRET;
  if (!required) return true;
  return req.headers["x-clipsey-worker-key"] === required;
}

async function readJson(req: http.IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(json),
  });
  res.end(json);
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  await assertTools();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

      // Public for Railway / load-balancer probes.
      // Also queues mentor observe on wake — sleep can kill a delayed setTimeout,
      // so the wake ping itself must start the job (debounced).
      if (req.method === "GET" && url.pathname === "/health") {
        const wake = url.searchParams.get("wake");
        // Default: schedule on every health hit from cron (?wake=1 or bare /health).
        // Skip with ?wake=0 for pure liveness probes if needed.
        const observe =
          wake === "0" ? { scheduled: false as const, reason: "disabled" as const } : scheduleWakeObserve("health_wake");
        send(res, 200, { ok: true, service: "clipsey-worker", observe });
        return;
      }

      if (!authorize(req)) {
        send(res, 401, { error: "Unauthorized" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/watch/status") {
        send(res, 200, { ok: true, ...(await getWatchStatus()) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/watch/stop") {
        send(res, 200, await stopWatch());
        return;
      }

      if (req.method === "POST" && url.pathname === "/watch/run") {
        const body = await readJson(req);
        const started = startWatch({
          ownedAccountId:
            typeof body.ownedAccountId === "string" ? body.ownedAccountId : undefined,
          limitPerSource:
            typeof body.limitPerSource === "number"
              ? body.limitPerSource
              : Number(process.env.LIMIT_PER_SOURCE ?? 20),
          repoRoot,
        });
        send(res, started.alreadyRunning ? 200 : 202, { background: true, ...started });
        return;
      }

      if (req.method === "POST" && url.pathname === "/metrics/sync") {
        const body = await readJson(req);
        const ownedAccountId =
          typeof body.ownedAccountId === "string" ? body.ownedAccountId : undefined;
        const brain = await runPerformanceBrainTick({
          ownedAccountId,
          force: Boolean(body.force),
        });
        send(res, 200, { ok: true, sync: brain.sync, learning: brain.learning });
        return;
      }

      if (req.method === "POST" && url.pathname === "/brain/reflect") {
        const brands = await reflectAllBrandBriefs();
        const suggestions = await refreshPostSuggestions();
        send(res, 200, { ok: true, brands, suggestions });
        return;
      }

      if (req.method === "POST" && url.pathname === "/brain/clips/top") {
        const body = await readJson(req);
        const limit = typeof body.limit === "number" ? body.limit : 20;
        const { listTopTwitchClips } = await import("@clipsey/platforms");
        const clips = await listTopTwitchClips({
          limit,
          force: body.force === true,
        });
        send(res, 200, { ok: true, clips });
        return;
      }

      if (req.method === "POST" && url.pathname === "/brain/clips/kick") {
        const body = await readJson(req);
        const limit = typeof body.limit === "number" ? body.limit : 20;
        const { listTopKickClips } = await import("@clipsey/platforms/kick-clips-browser");
        const clips = await listTopKickClips({
          limit,
          force: body.force === true,
        });
        send(res, 200, { ok: true, clips });
        return;
      }

      if (req.method === "POST" && url.pathname === "/brain/mentor-actions/publish") {
        const body = await readJson(req);
        const proposalId = typeof body.proposalId === "string" ? body.proposalId : "";
        if (!proposalId) {
          send(res, 400, { error: "proposalId is required" });
          return;
        }
        const { publishMentorActionProposal } = await import(
          "@clipsey/agent/publish-mentor-action"
        );
        const result = await publishMentorActionProposal(proposalId);
        send(res, 200, { ...result });
        return;
      }

      if (req.method === "POST" && url.pathname === "/brain/mentor-observe") {
        const body = await readJson(req);
        const ownedAccountId =
          typeof body.ownedAccountId === "string" ? body.ownedAccountId : undefined;
        // Specific account: run directly. Full tick: go through shared runner so
        // wake-scheduled + cron POST coalesce instead of double-scanning.
        if (ownedAccountId) {
          const tick = await runMentorObserveTick({
            ownedAccountId,
            limit:
              typeof body.limit === "number"
                ? body.limit
                : Number(process.env.MENTOR_TIMELINE_LIMIT ?? 40),
          });
          send(res, 200, { ok: true, ...tick });
          return;
        }
        const tick = await runWorkerTick({ force: true, reason: "http_post" });
        send(res, 200, { via: "worker_tick", ...tick });
        return;
      }

      if (req.method === "GET" && url.pathname === "/brain/mentor-observe") {
        const ownedAccountId = url.searchParams.get("ownedAccountId") ?? undefined;
        send(res, 200, { ok: true, ...(await getMentorObserveStatus(ownedAccountId)) });
        return;
      }

      // Download render from bucket + upload to X/YT on Railway (not Vercel).
      if (req.method === "POST" && url.pathname === "/publish") {
        const body = await readJson(req);
        const jobId = typeof body.jobId === "string" ? body.jobId : "";
        if (!jobId) {
          send(res, 400, { error: "jobId is required" });
          return;
        }
        try {
          const job = await publishApprovedJob(
            jobId,
            typeof body.caption === "string" ? body.caption : undefined,
          );
          send(res, 200, { ok: true, job });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const maybeJob = (err as { job?: unknown })?.job;
          send(res, 400, { error: message, job: maybeJob });
        }
        return;
      }

      send(res, 404, { error: "Not found" });
    } catch (err) {
      console.error("[clipsey-worker]", err);
      send(res, 500, { error: err instanceof Error ? err.message : "Worker error" });
    }
  });

  server.listen(PORT, () => {
    console.log(`[clipsey-worker] HTTP listening on :${PORT}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
