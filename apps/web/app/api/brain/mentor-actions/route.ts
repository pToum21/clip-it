import {
  listMentorActionProposals,
  runMentorProposeTick,
} from "@clipsey/agent/mentor-act";
import { NextResponse } from "next/server";

export const maxDuration = 180;
export const dynamic = "force-dynamic";

/** GET queued / recent mentor action proposals. */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const ownedAccountId = url.searchParams.get("ownedAccountId") ?? undefined;
    const filter = (url.searchParams.get("filter") ?? "queue").toLowerCase();
    const all = url.searchParams.get("all") === "1";
    const states =
      all || filter === "all"
        ? ([
            "awaiting_approval",
            "approved",
            "rejected",
            "needs_work",
            "published",
            "skipped",
            "failed",
            "publishing",
          ] as const)
        : filter === "approved"
          ? (["approved", "published", "publishing", "failed"] as const)
          : filter === "rejected"
            ? (["rejected"] as const)
            : filter === "needs_work" || filter === "needs-work"
              ? (["needs_work"] as const)
              : (["awaiting_approval"] as const);
    const rows = await listMentorActionProposals({
      ownedAccountId,
      states: [...states],
      limit: all || filter !== "queue" ? 80 : 40,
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
