import { featuresFromJob, recordOutcome } from "@clipsey/agent";
import { agentEvents, jobs, ownedAccounts, sourceAccounts } from "@clipsey/db";
import { publishYoutubeShort, youtubeOAuthConfigured } from "@clipsey/platforms";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await request.json()) as {
      action?: "approve" | "reject";
      caption?: string;
    };

    if (body.action !== "approve" && body.action !== "reject") {
      return NextResponse.json({ error: "action must be approve or reject" }, { status: 400 });
    }

    const [job] = await db().select().from(jobs).where(eq(jobs.id, id)).limit(1);
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });
    if (job.state !== "awaiting_approval") {
      return NextResponse.json({ error: `Job is ${job.state}, not awaiting_approval` }, { status: 400 });
    }

    const [owned] = await db()
      .select()
      .from(ownedAccounts)
      .where(eq(ownedAccounts.id, job.ownedAccountId))
      .limit(1);

    let sourceHandle: string | undefined;
    let sourceNiches: string[] | undefined;
    if (job.sourceAccountId) {
      const [source] = await db()
        .select()
        .from(sourceAccounts)
        .where(eq(sourceAccounts.id, job.sourceAccountId))
        .limit(1);
      sourceHandle = source?.handle;
      sourceNiches = source?.nicheTags ?? [];
    }

    const payload = {
      ...job.payload,
      caption: typeof body.caption === "string" ? body.caption : job.payload.caption,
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

    // approve
    const nextState: "publishing" | "published" = "published";
    let nextPayload = { ...payload };

    if (owned?.platform === "youtube" && owned.oauthTokens?.accessToken && payload.renderPath) {
      if (!youtubeOAuthConfigured()) {
        nextPayload.publishError = "Google OAuth env not configured";
      } else {
        await db()
          .update(jobs)
          .set({ state: "publishing", payload: nextPayload, updatedAt: new Date() })
          .where(eq(jobs.id, id));

        try {
          const published = await publishYoutubeShort({
            tokens: owned.oauthTokens,
            filePath: payload.renderPath,
            title: (payload.caption || payload.title || "Clipsey Short").slice(0, 95),
            description: payload.caption || payload.title || "Posted via Clipsey",
          });

          nextPayload = {
            ...nextPayload,
            publishedExternalId: published.videoId ?? undefined,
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
        } catch (err) {
          nextPayload.publishError = err instanceof Error ? err.message : String(err);
          await db().insert(agentEvents).values({
            ownedAccountId: job.ownedAccountId,
            kind: "publish_error",
            message: nextPayload.publishError,
          });
        }
      }
    } else {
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
        message: owned?.oauthTokens?.accessToken
          ? `approved ${id}`
          : `approved ${id} (YouTube not connected — connect on /ACCOUNTS to auto-publish)`,
      });
    }

    const [updated] = await db()
      .update(jobs)
      .set({
        state: nextState,
        payload: nextPayload,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, id))
      .returning();

    return NextResponse.json({ job: updated });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Failed to update job" }, { status: 500 });
  }
}
