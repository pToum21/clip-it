import { getWatchStatus } from "@clipsey/agent";
import { NextResponse } from "next/server";
import { workerFetch, workerUrl } from "@/lib/worker";

export async function GET() {
  try {
    if (workerUrl()) {
      const res = await workerFetch("/watch/status");
      const data = await res.json();
      return NextResponse.json(data, { status: res.status });
    }

    const status = await getWatchStatus();
    return NextResponse.json({ ok: true, ...status });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { ok: false, running: false, error: error instanceof Error ? error.message : "status failed" },
      { status: 500 },
    );
  }
}
