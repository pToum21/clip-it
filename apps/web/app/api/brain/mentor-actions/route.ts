import {
  listMentorActionProposals,
  runMentorProposeTick,
} from "@clipsey/agent/mentor-act";
import { NextResponse } from "next/server";

export const maxDuration = 120;
export const dynamic = "force-dynamic";

/** GET queued / recent mentor action proposals. */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const ownedAccountId = url.searchParams.get("ownedAccountId") ?? undefined;
    const all = url.searchParams.get("all") === "1";
    const rows = await listMentorActionProposals({
      ownedAccountId,
      states: all
        ? [
            "awaiting_approval",
            "approved",
            "rejected",
            "published",
            "skipped",
            "failed",
            "publishing",
          ]
        : ["awaiting_approval", "approved"],
      limit: all ? 80 : 40,
    });
    return NextResponse.json(
      { ok: true, proposals: rows },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "List actions failed" },
      { status: 500 },
    );
  }
}

/** POST run propose tick (queues awaiting_approval only). */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      ownedAccountId?: string;
      opportunity?: string;
      maxProposals?: number;
    };
    const result = await runMentorProposeTick({
      ownedAccountId: body.ownedAccountId,
      opportunity: body.opportunity,
      maxProposals: body.maxProposals,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Propose failed" },
      { status: 500 },
    );
  }
}
