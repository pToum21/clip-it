import { getMentorObserveStatus, runMentorObserveTick } from "@clipsey/agent";
import { NextResponse } from "next/server";
import { workerFetch, workerUrl } from "@/lib/worker";

export const maxDuration = 300;

/** GET observe status — always local DB (no Railway wake). */
export async function GET(request: Request) {
  try {
    const ownedAccountId =
      new URL(request.url).searchParams.get("ownedAccountId") ?? undefined;
    return NextResponse.json({ ok: true, ...(await getMentorObserveStatus(ownedAccountId)) });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Mentor status failed" },
      { status: 500 },
    );
  }
}

/** POST run one observe ingest (prefer Railway worker; fall back to local). */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      ownedAccountId?: string;
      limit?: number;
    };

    if (workerUrl()) {
      try {
        const res = await workerFetch("/brain/mentor-observe", {
          method: "POST",
          body: JSON.stringify({
            ownedAccountId: body.ownedAccountId,
            limit: body.limit,
          }),
          signal: AbortSignal.timeout(45_000),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) return NextResponse.json(data);
        console.warn("[mentor-observe] worker failed, falling back locally", data);
      } catch (err) {
        console.warn("[mentor-observe] worker unreachable, falling back locally", err);
      }
    }

    const tick = await runMentorObserveTick({
      ownedAccountId: body.ownedAccountId,
      limit: body.limit,
    });
    return NextResponse.json({ ok: true, ...tick, via: "local" });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Mentor observe failed" },
      { status: 500 },
    );
  }
}
