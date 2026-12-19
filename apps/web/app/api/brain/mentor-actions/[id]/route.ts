import {
  markMentorActionManualPosted,
  unlockMentorActionPublishing,
  updateMentorActionProposal,
} from "@clipsey/agent/mentor-act";
import { workerFetch, workerPublishUrl } from "@/lib/worker";
import { NextResponse } from "next/server";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** PATCH edit draft, approve, reject, needs work, mark posted, or unlock stuck publishing. */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as {
      draftText?: string | null;
      state?: "awaiting_approval" | "skipped" | "approved" | "rejected" | "needs_work";
      feedbackNote?: string;
      feedbackGood?: string;
      feedbackGap?: string;
      markManualPosted?: boolean;
      publishedUrlOrId?: string | null;
      unlockPublishing?: boolean;
    };
    if (body.markManualPosted) {
      const result = await markMentorActionManualPosted(id, {
        publishedUrlOrId: body.publishedUrlOrId,
      });
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
    }
    if (body.unlockPublishing) {
      const result = await unlockMentorActionPublishing(id);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
    }
    const result = await updateMentorActionProposal(id, body);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.error === "proposal not found" ? 404 : 400 },
      );
    }
    return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Update failed" },
      { status: 500 },
    );
  }
}

/** POST = human pressed publish — always via worker (Playwright must not load in Next). */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const publishBase = workerPublishUrl();
    if (!publishBase) {
      return NextResponse.json(
        {
          error:
            "WORKER_PUBLISH_URL (or WORKER_URL) is required for /POST LIVE. Locally: pnpm dev:worker + WORKER_PUBLISH_URL=http://127.0.0.1:8787",
        },
        { status: 503 },
      );
    }

    // Never retry a long browser publish — a 504 mid-flight would start a second
    // Playwright session while the first still posts, then leave DB/UI racing.
    const res = await workerFetch("/brain/mentor-actions/publish", {
      method: "POST",
      body: JSON.stringify({ proposalId: id }),
      retries: 1,
      signal: AbortSignal.timeout(280_000),
      baseUrl: publishBase,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json(
        { error: (data as { error?: string }).error ?? `Worker publish failed (${res.status})` },
        { status: res.status >= 400 ? res.status : 502 },
      );
    }
    return NextResponse.json(
      { ...data, via: "worker" },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Publish failed" },
      { status: 500 },
    );
  }
}
