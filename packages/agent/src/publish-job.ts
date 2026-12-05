import { mkdir, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import {
  agentEvents,
  getDb,
  jobs,
  ownedAccounts,
  sourceAccounts,
  type JobPayload,
} from "@clipsey/db";
import { downloadStorageObject } from "@clipsey/media";
import {
  publishXVideo,
  publishYoutubeShort,
  xOAuthConfigured,
  youtubeOAuthConfigured,
} from "@clipsey/platforms";
import { featuresFromJob, recordOutcome } from "./learning";
import { syncOwnedPostMetrics } from "./post-metrics";
import { upsertDecisionCase } from "./decision-cases";

async function materializeRender(payload: {
  renderKey?: string;
  renderPath?: string;
}): Promise<{ filePath: string; cleanup?: string }> {
  if (payload.renderKey) {
    const buf = await downloadStorageObject(payload.renderKey);
    if (!buf?.length) throw new Error("render missing from storage");
    const dir = path.join(os.tmpdir(), "clipsey-publish");
    await mkdir(dir, { recursive: true });
    const filePath = path.join(dir, `${Date.now()}-${Math.random().toString(16).slice(2)}.mp4`);
    await writeFile(filePath, buf);
    return { filePath, cleanup: filePath };
  }
  if (payload.renderPath) {
    return { filePath: payload.renderPath };
  }
  throw new Error("no renderKey/renderPath on job");
}

async function loadSourceMeta(sourceAccountId: string | null) {
  if (!sourceAccountId) {
    return {
      sourceHandle: undefined as string | undefined,
      sourceNiches: undefined as string[] | undefined,
    };
  }
  const db = getDb();
  const [source] = await db
    .select()
    .from(sourceAccounts)
    .where(eq(sourceAccounts.id, sourceAccountId))
    .limit(1);
  return { sourceHandle: source?.handle, sourceNiches: source?.nicheTags ?? [] };
}

/**
 * Download render (preferably on Railway worker) and upload to X / YouTube.
 * Keeping this off Vercel avoids Fast Origin Transfer on multi‑MB MP4s.
 */
export async function publishApprovedJob(jobId: string, captionOverride?: string) {
  const db = getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
  if (!job) throw new Error("Job not found");

  const [owned] = await db
    .select()
    .from(ownedAccounts)
    .where(eq(ownedAccounts.id, job.ownedAccountId))
    .limit(1);
  if (!owned) throw new Error("owned account missing");

  const { sourceHandle, sourceNiches } = await loadSourceMeta(job.sourceAccountId);
  const payload: JobPayload = {
    ...job.payload,
    caption: typeof captionOverride === "string" ? captionOverride : job.payload.caption,
  };
  const platform = owned.platform;

  if (platform !== "youtube" && platform !== "x") {
    throw new Error(`publish not supported for ${platform}`);
  }
  if (!owned.oauthTokens?.accessToken) {
    throw new Error(`connect ${platform === "x" ? "X" : "YouTube"} on /ACCOUNTS first`);
  }
  if (platform === "youtube" && !youtubeOAuthConfigured()) {
    throw new Error("Google OAuth env not configured");
  }
  if (platform === "x" && !xOAuthConfigured()) {
    throw new Error("X OAuth env not configured (X_CLIENT_ID / SECRET)");
  }
  if (!payload.renderKey && !payload.renderPath) {
    throw new Error("no render available to post");
  }
  if (payload.publishedExternalId) {
    throw new Error("already posted");
  }
  if (job.state !== "published" && job.state !== "publishing") {
    throw new Error(`Job is ${job.state} — approve it on /APPROVALS first`);
  }

  let nextPayload: JobPayload = { ...payload, publishError: undefined };
  await db
    .update(jobs)
    .set({ state: "publishing", payload: nextPayload, updatedAt: new Date() })
    .where(eq(jobs.id, jobId));

  let cleanup: string | undefined;
  try {
    const local = await materializeRender(payload);
    cleanup = local.cleanup;
    const caption = (payload.caption || payload.title || "Posted via Clipsey").trim();

    if (platform === "youtube") {
      const published = await publishYoutubeShort({
        tokens: owned.oauthTokens,
        filePath: local.filePath,
        title: caption.slice(0, 95),
        description: caption,
      });
      nextPayload = {
        ...nextPayload,
        publishedExternalId: published.videoId ?? undefined,
        publishedAt: new Date().toISOString(),
        publishError: undefined,
      };
      await db
        .update(ownedAccounts)
        .set({ oauthTokens: published.tokens, updatedAt: new Date() })
        .where(eq(ownedAccounts.id, owned.id));
      await recordOutcome({
        ownedAccountId: job.ownedAccountId,
        jobId: job.id,
        sourceAccountId: job.sourceAccountId,
        action: "published",
        label: payload.title,
        durationSeconds: payload.durationSeconds,
        features: {
          ...featuresFromJob(payload, sourceHandle, sourceNiches),
          youtubeVideoId: published.videoId,
        },
      });
      await db.insert(agentEvents).values({
        ownedAccountId: job.ownedAccountId,
        kind: "published",
        message: `published to YouTube ${published.videoId ?? ""}`.trim(),
      });
    } else {
      const published = await publishXVideo({
        tokens: owned.oauthTokens,
        filePath: local.filePath,
        text: caption,
      });
      nextPayload = {
        ...nextPayload,
        publishedExternalId: published.postId ?? undefined,
        publishedAt: new Date().toISOString(),
        publishError: undefined,
      };
      await db
        .update(ownedAccounts)
        .set({ oauthTokens: published.tokens, updatedAt: new Date() })
        .where(eq(ownedAccounts.id, owned.id));
      await recordOutcome({
        ownedAccountId: job.ownedAccountId,
        jobId: job.id,
        sourceAccountId: job.sourceAccountId,
        action: "published",
        label: payload.title,
        durationSeconds: payload.durationSeconds,
        features: {
          ...featuresFromJob(payload, sourceHandle, sourceNiches),
          xPostId: published.postId,
        },
      });
      await db.insert(agentEvents).values({
        ownedAccountId: job.ownedAccountId,
        kind: "published",
        message: `published to X ${published.postId ?? ""}`.trim(),
      });
    }

    const [updated] = await db
      .update(jobs)
      .set({ state: "published", payload: nextPayload, updatedAt: new Date() })
      .where(eq(jobs.id, jobId))
      .returning();

    await upsertDecisionCase({
      jobId,
      ownedAccountId: job.ownedAccountId,
      sourceAccountId: job.sourceAccountId,
      patch: {
        decision: "published",
        caption: nextPayload.caption,
        publishedExternalId: nextPayload.publishedExternalId,
        publishedAt: nextPayload.publishedAt,
        platform,
      },
    });

    try {
      await syncOwnedPostMetrics({
        ownedAccountId: job.ownedAccountId,
        force: true,
        limit: 8,
        staleMinutes: 0,
      });
      const [fresh] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
      return fresh ?? updated;
    } catch {
      return updated;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    nextPayload = { ...nextPayload, publishError: message };
    await db.insert(agentEvents).values({
      ownedAccountId: job.ownedAccountId,
      kind: "publish_error",
      message,
    });
    const [updated] = await db
      .update(jobs)
      .set({ state: "published", payload: nextPayload, updatedAt: new Date() })
      .where(eq(jobs.id, jobId))
      .returning();
    throw Object.assign(new Error(message), { job: updated });
  } finally {
    if (cleanup) {
      try {
        await unlink(cleanup);
      } catch {
        // ignore
      }
    }
  }
}
