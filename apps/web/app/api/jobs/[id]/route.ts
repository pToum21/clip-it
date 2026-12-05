import {
  captionTooSimilarToSource,
  featuresFromJob,
  llmConfigured,
  loadTasteModel,
  publishApprovedJob,
  recordOutcome,
  rewriteClipCopy,
  upsertDecisionCase,
  winnerStyleCaptions,
} from "@clipsey/agent";
import { agentEvents, jobs, ownedAccounts, sourceAccounts } from "@clipsey/db";
import { and, desc, eq, ne } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { workerFetch, workerUrl } from "@/lib/worker";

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
    if (row.payload.llm?.captionEdited || row.payload.llm?.captionGenerated) {
      out.push(caption);
    }
    if (out.length >= 5) break;
  }
  return out;
}

// Local fallback publish can still be slow; worker path is preferred.
export const maxDuration = 300;

async function loadSourceMeta(sourceAccountId: string | null) {
  if (!sourceAccountId) {
    return {
      sourceHandle: undefined as string | undefined,
      sourceNiches: undefined as string[] | undefined,
    };
  }
  const [source] = await db()
    .select()
    .from(sourceAccounts)
    .where(eq(sourceAccounts.id, sourceAccountId))
    .limit(1);
  return { sourceHandle: source?.handle, sourceNiches: source?.nicheTags ?? [] };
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
      rejectReason?: string;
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
      const winners = await winnerStyleCaptions(owned.id, 5);
      const legacy = await styleExamplesForAccount(owned.id, id);
      const styleExamples = winners.styleExamples.length
        ? winners.styleExamples
        : legacy;
      const copy = await rewriteClipCopy({
        title,
        sourceHandle,
        platform: owned.platform,
        identity: owned.identityPack,
        engagement: job.payload.engagement,
        patterns: taste.patterns.map((p) => p.hypothesis),
        styleExamples,
        avoidCaption: avoidCaption ?? winners.avoidExamples[0],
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
              reason: copy.reason,
            },
          },
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, id))
        .returning();
      await upsertDecisionCase({
        jobId: id,
        ownedAccountId: job.ownedAccountId,
        sourceAccountId: job.sourceAccountId,
        patch: {
          caption: copy.caption,
          hook: copy.hook,
          captionReason: copy.reason,
          captionEdited: false,
        },
      });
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
      const caption =
        typeof body.caption === "string" ? body.caption : job.payload.caption;

      // Prefer Railway worker so MP4 download+upload never crosses Vercel FOT.
      if (workerUrl()) {
        try {
          const res = await workerFetch("/publish", {
            method: "POST",
            body: JSON.stringify({ jobId: id, caption }),
          });
          const data = (await res.json()) as {
            error?: string;
            job?: unknown;
          };
          if (!res.ok) {
            return NextResponse.json(
              { error: data.error ?? "Worker publish failed", job: data.job },
              { status: res.status >= 400 ? res.status : 400 },
            );
          }
          return NextResponse.json({ job: data.job });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return NextResponse.json({ error: message }, { status: 502 });
        }
      }

      try {
        const updated = await publishApprovedJob(id, caption);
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
      typeof body.caption === "string" &&
      captionTooSimilarToSource(nextCaption ?? "", title) &&
      dbCaption &&
      !captionTooSimilarToSource(dbCaption, title)
    ) {
      nextCaption = dbCaption;
    }

    const rejectReason =
      typeof body.rejectReason === "string" && body.rejectReason.trim()
        ? body.rejectReason.trim().slice(0, 40)
        : undefined;

    const payload = {
      ...job.payload,
      caption: nextCaption || job.payload.caption,
      ...(rejectReason ? { rejectReason } : {}),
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
        features: {
          ...featuresFromJob(payload, sourceHandle, sourceNiches),
          rejectReason,
        },
      });
      await upsertDecisionCase({
        jobId: id,
        ownedAccountId: job.ownedAccountId,
        sourceAccountId: job.sourceAccountId,
        patch: {
          decision: "reject",
          rejectReason,
          caption: payload.caption,
          title: payload.title,
          durationSeconds: payload.durationSeconds,
          sourceHandle,
          nicheTags: sourceNiches,
        },
      });
      await db().insert(agentEvents).values({
        ownedAccountId: job.ownedAccountId,
        kind: "reject",
        message: rejectReason ? `rejected ${id} (${rejectReason})` : `rejected ${id}`,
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
    await upsertDecisionCase({
      jobId: id,
      ownedAccountId: job.ownedAccountId,
      sourceAccountId: job.sourceAccountId,
      patch: {
        decision: "approve",
        caption: payload.caption,
        title: payload.title,
        durationSeconds: payload.durationSeconds,
        sourceHandle,
        nicheTags: sourceNiches,
        captionEdited: payload.llm?.captionEdited,
      },
    });
    await db().insert(agentEvents).values({
      ownedAccountId: job.ownedAccountId,
      kind: "approve",
      message: `approved ${id} — post from /HISTORY when ready`,
    });
    return NextResponse.json({ job: updated });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Job update failed" },
      { status: 500 },
    );
  }
}
