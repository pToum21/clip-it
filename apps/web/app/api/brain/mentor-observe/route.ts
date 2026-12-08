import { getMentorObserveStatus, runMentorObserveTick } from "@clipsey/agent";
import { NextResponse } from "next/server";
import { workerFetch, workerUrl } from "@/lib/worker";

export const maxDuration = 300;

/** GET observe status (day N/7, briefs, event counts). */
export async function GET(request: Request) {
  try {
    const ownedAccountId =
      new URL(request.url).searchParams.get("ownedAccountId") ?? undefined;

    if (workerUrl()) {
      const path = ownedAccountId
        ? `/brain/mentor-observe?ownedAccountId=${encodeURIComponent(ownedAccountId)}`
        : "/brain/mentor-observe";
      const res = await workerFetch(path, { method: "GET" });
      const data = await res.json();
      if (!res.ok) {
        return NextResponse.json(
          { error: data.error ?? "Worker mentor status failed" },
          { status: 502 },
        );
      }
      return NextResponse.json(data);
    }

    return NextResponse.json({ ok: true, ...(await getMentorObserveStatus(ownedAccountId)) });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Mentor status failed" },
      { status: 500 },
    );
  }
}

/** POST run one observe ingest (prefer Railway worker for X API + cookies). */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      ownedAccountId?: string;
      limit?: number;
    };

    if (workerUrl()) {
      const res = await workerFetch("/brain/mentor-observe", {
        method: "POST",
        body: JSON.stringify({
          ownedAccountId: body.ownedAccountId,
          limit: body.limit,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        return NextResponse.json(
          { error: data.error ?? "Worker mentor observe failed" },
          { status: 502 },
        );
      }
      return NextResponse.json(data);
    }

    const tick = await runMentorObserveTick({
      ownedAccountId: body.ownedAccountId,
      limit: body.limit,
    });
    return NextResponse.json({ ok: true, ...tick });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Mentor observe failed" },
      { status: 500 },
    );
  }
}
