import { syncOwnedPostMetrics } from "@clipsey/agent";
import { NextResponse } from "next/server";

export const maxDuration = 120;

/** Pull X / YouTube stats for posted jobs into job.payload.ownedPerformance. */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      ownedAccountId?: string;
      force?: boolean;
      limit?: number;
    };
    const sync = await syncOwnedPostMetrics({
      ownedAccountId:
        typeof body.ownedAccountId === "string" ? body.ownedAccountId : undefined,
      force: Boolean(body.force),
      limit: typeof body.limit === "number" ? body.limit : 40,
      staleMinutes: body.force ? 0 : 30,
    });
    return NextResponse.json({ ok: true, sync });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Metrics sync failed" },
      { status: 500 },
    );
  }
}
