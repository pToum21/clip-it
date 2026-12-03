import { mkdir, writeFile, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  captionTooSimilarToSource,
  featuresFromJob,
  llmConfigured,
  loadTasteModel,
  recordOutcome,
  rewriteClipCopy,
  syncOwnedPostMetrics,
} from "@clipsey/agent";
import { agentEvents, jobs, ownedAccounts, sourceAccounts, type JobPayload } from "@clipsey/db";
import { downloadStorageObject } from "@clipsey/media";
import {
  publishXVideo,
  publishYoutubeShort,
  xOAuthConfigured,
  youtubeOAuthConfigured,
} from "@clipsey/platforms";
import { and, desc, eq, ne } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

async function styleExamplesForAccount(ownedAccountId: string, excludeJobId: string) {
  const rows = await db()
    .select({ payload: jobs.payload })
    .from(jobs)
    .where(and(eq(jobs.ownedAccountId, ownedAccountId), ne(jobs.id, excludeJobId)))
    .orderBy(desc(jobs.updatedAt))
    .limit(40);

  const out: string[] = [];
  for (const row of rows) {
    const caption = row.payload.caption?.trim();
    const title = row.payload.title?.trim() ?? "";
    if (!caption) continue;
    if (caption.toLowerCase() === title.toLowerCase()) continue;
    // Prefer human edits; still learn from generated drafts that stuck.
    if (row.payload.llm?.captionEdited || row.payload.llm?.captionGenerated) {
      out.push(caption);
    }
    if (out.length >= 5) break;
  }
  return out;
}

// Video upload + X processing can exceed default serverless limits.
export const maxDuration = 300;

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
  if (!sourceAccountId) return { sourceHandle: undefined as string | undefined, sourceNiches: undefined as string[] | undefined };
  const [source] = await db()
    .select()
    .from(sourceAccounts)
    .where(eq(sourceAccounts.id, sourceAccountId))
    .limit(1);
  return { sourceHandle: source?.handle, sourceNiches: source?.nicheTags ?? [] };
}

/** Explicit History → Post: upload to X or YouTube. */
async function publishApprovedJob(input: {
  jobId: string;
  job: typeof jobs.$inferSelect;
  owned: typeof ownedAccounts.$inferSelect;
  payload: JobPayload;
  sourceHandle?: string;
  sourceNiches?: string[];
}) {
  const { jobId, job, owned, payload, sourceHandle, sourceNiches } = input;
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

  let nextPayload: JobPayload = { ...payload, publishError: undefined };
  await db()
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
        publishError: undefined,
      };
      await db()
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
      await db().insert(agentEvents).values({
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
        publishError: undefined,
      };
      await db()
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
      await db().insert(agentEvents).values({
        ownedAccountId: job.ownedAccountId,
        kind: "published",
        message: `published to X ${published.postId ?? ""}`.trim(),
      });
    }

    const [updated] = await db()
      .update(jobs)
      .set({ state: "published", payload: nextPayload, updatedAt: new Date() })
      .where(eq(jobs.id, jobId))
      .returning();

    // Seed ownedPerformance right after post (may be zeros until platform indexes).
    try {
      await syncOwnedPostMetrics({
        ownedAccountId: job.ownedAccountId,
        force: true,
        limit: 8,
        staleMinutes: 0,
      });
      const [fresh] = await db().select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
      return fresh ?? updated;
    } catch {
      return updated;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    nextPayload = { ...nextPayload, publishError: message };
    await db().insert(agentEvents).values({
      ownedAccountId: job.ownedAccountId,
      kind: "publish_error",
      message,
    });
    const [updated] = await db()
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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await request.json()) as {
      action?:
        | "approve"
        | "reject"
        | "post"
        | "update_caption"
        | "regenerate_caption"
        | "unlock_repost";
      caption?: string;
    };

    if (
      body.action !== "approve" &&
      body.action !== "reject" &&
      body.action !== "post" &&
      body.action !== "update_caption" &&
      body.action !== "regenerate_caption" &&
      body.action !== "unlock_repost"
    ) {
      return NextResponse.json(
        {
          error:
            "action must be approve, reject, post, update_caption, regenerate_caption, or unlock_repost",
        },
        { status: 400 },
      );
    }

    const [job] = await db().select().from(jobs).where(eq(jobs.id, id)).limit(1);
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    const [owned] = await db()
      .select()
      .from(ownedAccounts)
      .where(eq(ownedAccounts.id, job.ownedAccountId))
      .limit(1);

    const { sourceHandle, sourceNiches } = await loadSourceMeta(job.sourceAccountId);

    if (body.action === "unlock_repost") {
      if (job.state !== "published" && job.state !== "publishing") {
        return NextResponse.json(
          { error: `cannot unlock repost while job is ${job.state}` },
          { status: 400 },
        );
      }
      if (!job.payload.publishedExternalId) {
        return NextResponse.json({ error: "nothing to unlock — not marked posted" }, { status: 400 });
      }
      const priorId = job.payload.publishedExternalId;
      const [updated] = await db()
        .update(jobs)
        .set({
          state: "published",
          payload: {
            ...job.payload,
            publishedExternalId: undefined,
            publishError: undefined,
            priorPublishedExternalId: priorId,
          },
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, id))
        .returning();
      await db().insert(agentEvents).values({
        ownedAccountId: job.ownedAccountId,
        kind: "publish",
        message: `repost unlocked — cleared external id ${priorId}`,
      });
      return NextResponse.json({ job: updated });
    }

    if (body.action === "regenerate_caption") {
      if (
        job.state !== "published" &&
        job.state !== "publishing" &&
        job.state !== "awaiting_approval"
      ) {
        return NextResponse.json(
          { error: `cannot regenerate caption while job is ${job.state}` },
          { status: 400 },
        );
      }
      if (!owned) {
        return NextResponse.json({ error: "owned account missing" }, { status: 400 });
      }
      if (!llmConfigured()) {
        return NextResponse.json(
          { error: "OPENAI_API_KEY missing on web — set it on Vercel to regenerate captions" },
          { status: 400 },
        );
      }
      const title = job.payload.title?.trim();
      if (!title) {
        return NextResponse.json({ error: "job has no source title to rewrite" }, { status: 400 });
      }
      const current = job.payload.caption?.trim();
      const avoidCaption =
        current && current.toLowerCase() !== title.toLowerCase() ? current : undefined;
      const taste = await loadTasteModel(owned.id);
      const styleExamples = await styleExamplesForAccount(owned.id, id);
      const copy = await rewriteClipCopy({
        title,
        sourceHandle,
        platform: owned.platform,
        identity: owned.identityPack,
        engagement: job.payload.engagement,
        patterns: taste.patterns.map((p) => p.hypothesis),
        styleExamples,
        avoidCaption,
      });
      if (!copy) {
        return NextResponse.json(
          {
            error:
              "model returned empty or a caption too similar to the source — try again",
          },
          { status: 400 },
        );
      }
      const [updated] = await db()
        .update(jobs)
        .set({
          payload: {
            ...job.payload,
            caption: copy.caption,
            hook: copy.hook,
            llm: {
              ...(job.payload.llm ?? {}),
              model: copy.model,
              captionGenerated: true,
              captionEdited: false,
            },
          },
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, id))
        .returning();
      await db().insert(agentEvents).values({
        ownedAccountId: job.ownedAccountId,
        kind: "llm",
        message: `caption regenerated (${copy.model}) — ${copy.hook}`,
      });
      return NextResponse.json({ job: updated });
    }

    if (body.action === "update_caption") {
      if (typeof body.caption !== "string") {
        return NextResponse.json({ error: "caption is required" }, { status: 400 });
      }
      const caption = body.caption.trim();
      if (!caption) {
        return NextResponse.json({ error: "caption cannot be empty" }, { status: 400 });
      }
      if (
        job.state !== "published" &&
        job.state !== "publishing" &&
        job.state !== "awaiting_approval"
      ) {
        return NextResponse.json(
          { error: `cannot edit caption while job is ${job.state}` },
          { status: 400 },
        );
      }
      const [updated] = await db()
        .update(jobs)
        .set({
          payload: {
            ...job.payload,
            caption,
            llm: {
              ...(job.payload.llm ?? {}),
              captionGenerated: true,
              captionEdited: true,
            },
          },
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, id))
        .returning();
      await db().insert(agentEvents).values({
        ownedAccountId: job.ownedAccountId,
        kind: "caption",
        message: `caption edited on ${id}`,
      });
      return NextResponse.json({ job: updated });
    }

    if (body.action === "post") {
      if (job.state !== "published" && job.state !== "publishing") {
        return NextResponse.json(
          { error: `Job is ${job.state} — approve it on /APPROVALS first` },
          { status: 400 },
        );
      }
      if (!owned) {
        return NextResponse.json({ error: "owned account missing" }, { status: 400 });
      }
      const payload = {
        ...job.payload,
        caption: typeof body.caption === "string" ? body.caption : job.payload.caption,
      };
      try {
        const updated = await publishApprovedJob({
          jobId: id,
          job,
          owned,
          payload,
          sourceHandle,
          sourceNiches,
        });
        return NextResponse.json({ job: updated });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const maybeJob = (err as { job?: unknown })?.job;
        return NextResponse.json(
          { error: message, job: maybeJob ?? undefined },
          { status: 400 },
        );
      }
    }

    if (job.state !== "awaiting_approval") {
      return NextResponse.json({ error: `Job is ${job.state}, not awaiting_approval` }, { status: 400 });
    }

    // Approvals textarea often still holds the source title after the LLM
    // rewrote the caption in the DB — don't clobber a real draft with OG text.
    let nextCaption =
      typeof body.caption === "string" ? body.caption.trim() : job.payload.caption;
    const title = job.payload.title ?? "";
    const dbCaption = job.payload.caption?.trim() ?? "";
    if (
      nextCaption &&
      dbCaption &&
      title &&
      captionTooSimilarToSource(nextCaption, title) &&
      !captionTooSimilarToSource(dbCaption, title)
    ) {
      nextCaption = dbCaption;
    }

    const payload = {
      ...job.payload,
      caption: nextCaption || job.payload.caption,
    };

    if (body.action === "reject") {
      const [updated] = await db()
        .update(jobs)
        .set({ state: "rejected", payload, updatedAt: new Date() })
        .where(eq(jobs.id, id))
        .returning();

      await recordOutcome({
        ownedAccountId: job.ownedAccountId,
        jobId: job.id,
        sourceAccountId: job.sourceAccountId,
        action: "reject",
        label: payload.title,
        durationSeconds: payload.durationSeconds,
        features: featuresFromJob(payload, sourceHandle, sourceNiches),
      });

      await db().insert(agentEvents).values({
        ownedAccountId: job.ownedAccountId,
        kind: "reject",
        message: `rejected job ${id}`,
      });

      return NextResponse.json({ job: updated });
    }

    // approve only — posting is a separate History action
    const [updated] = await db()
      .update(jobs)
      .set({
        state: "published",
        payload: { ...payload, publishError: undefined },
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, id))
      .returning();

    await recordOutcome({
      ownedAccountId: job.ownedAccountId,
      jobId: job.id,
      sourceAccountId: job.sourceAccountId,
      action: "approve",
      label: payload.title,
      durationSeconds: payload.durationSeconds,
      features: featuresFromJob(payload, sourceHandle, sourceNiches),
    });

    await db().insert(agentEvents).values({
      ownedAccountId: job.ownedAccountId,
      kind: "approve",
      message: `approved ${id} — post from /HISTORY when ready`,
    });

    return NextResponse.json({ job: updated });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Failed to update job" }, { status: 500 });
  }
}
