import { NextResponse } from "next/server";
import { workerFetch, workerUrl } from "@/lib/worker";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

function cronAuthorized(request: Request) {
  const expected =
    process.env.CRON_SECRET?.trim() || process.env.WORKER_SHARED_SECRET?.trim();
  if (!expected) return false;
  const auth = request.headers.get("authorization");
  return auth === `Bearer ${expected}`;
}

/** Vercel Schedule: wake Railway + run mentor observe every ~3h. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!workerUrl()) {
    return NextResponse.json({ error: "WORKER_URL is not configured" }, { status: 500 });
  }

  try {
    // 1) Cold-start / keep-alive
    const health = await workerFetch("/health?wake=1", {
      method: "GET",
      retries: 6,
      signal: AbortSignal.timeout(60_000),
    });
    const healthBody = await health.json().catch(() => ({}));
    if (!health.ok) {
      return NextResponse.json(
        { error: "Worker health failed", status: health.status, health: healthBody },
        { status: 502 },
      );
    }

    // Brief settle so a wake-scheduled tick can start; POST joins if already running.
    await new Promise((r) => setTimeout(r, 1500));

    // 2) Hold the HTTP connection open for the scan (also works if sleep is re-enabled).
    const observe = await workerFetch("/brain/mentor-observe", {
      method: "POST",
      body: "{}",
      retries: 2,
      signal: AbortSignal.timeout(280_000),
    });
    const data = await observe.json().catch(() => ({}));
    if (!observe.ok) {
      return NextResponse.json(
        { error: "Mentor observe failed", status: observe.status, data },
        { status: 502 },
      );
    }

    return NextResponse.json({
      ok: true,
      via: "vercel_schedule",
      health: healthBody,
      observe: data,
    });
  } catch (error) {
    console.error("[cron/mentor-observe]", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Cron mentor observe failed" },
      { status: 500 },
    );
  }
}
