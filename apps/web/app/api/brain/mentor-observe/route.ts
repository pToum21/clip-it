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
        // Short probe — full observe often exceeds this; fall back locally without spam.
        const res = await workerFetch("/brain/mentor-observe", {
          method: "POST",
          body: JSON.stringify({
            ownedAccountId: body.ownedAccountId,
            limit: body.limit,
          }),
          signal: AbortSignal.timeout(12_000),
          retries: 1,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) return NextResponse.json({ ...data, via: "worker" });
        console.warn(
          "[mentor-observe] worker status",
          res.status,
          "— falling back locally",
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn("[mentor-observe] worker skip —", msg.slice(0, 80), "— local fallback");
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
