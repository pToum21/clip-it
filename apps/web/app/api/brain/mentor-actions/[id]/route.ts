import {
  markMentorActionManualPosted,
  updateMentorActionProposal,
} from "@clipsey/agent/mentor-act";
import { publishMentorActionProposal } from "@clipsey/agent";
import { workerFetch, workerUrl } from "@/lib/worker";
import { NextResponse } from "next/server";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** PATCH edit draft, approve, reject, or mark manually posted. */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as {
      draftText?: string | null;
      state?: "awaiting_approval" | "skipped" | "approved" | "rejected";
      feedbackNote?: string;
      markManualPosted?: boolean;
    };
    if (body.markManualPosted) {
      const result = await markMentorActionManualPosted(id);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
    }
    const result = await updateMentorActionProposal(id, body);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 404 });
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

/** POST = human pressed publish — send live via worker (or local fallback). */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;

    if (workerUrl()) {
      try {
        const res = await workerFetch("/brain/mentor-actions/publish", {
          method: "POST",
          body: JSON.stringify({ proposalId: id }),
          retries: 3,
          signal: AbortSignal.timeout(280_000),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          return NextResponse.json(
            { ...data, via: "worker" },
            { headers: { "cache-control": "no-store" } },
          );
        }
        console.warn("[mentor-actions] worker publish", res.status, data);
      } catch (err) {
        console.warn(
          "[mentor-actions] worker publish skip",
          err instanceof Error ? err.message : err,
        );
      }
    }

    const result = await publishMentorActionProposal(id);
    return NextResponse.json(
      { ...result, via: "local" },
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
