import { getWatchStatus, stopWatch } from "@clipsey/agent";
import { NextResponse } from "next/server";
import { workerFetch, workerUrl } from "@/lib/worker";

export async function POST() {
  try {
    if (workerUrl()) {
      const res = await workerFetch("/watch/stop", { method: "POST", body: "{}" });
      const data = await res.json();
      return NextResponse.json(data, { status: res.status });
    }

    const before = await getWatchStatus();
    const result = await stopWatch();
    return NextResponse.json({
      ok: true,
      ...result,
      wasRunning: before.running,
      startedAt: before.startedAt,
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Stop failed" },
      { status: 500 },
    );
  }
}
