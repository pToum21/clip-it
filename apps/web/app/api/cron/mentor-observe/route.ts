import { runMentorObserveTick } from "@clipsey/agent";
import { NextResponse } from "next/server";

export const maxDuration = 300;

function authorized(request: Request) {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) return false;
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ")
    ? header.slice(7).trim()
    : "";
  const alt = request.headers.get("x-cron-secret")?.trim() ?? "";
  return bearer === expected || alt === expected;
}

/** Unattended mentor observe — invoked by external/GitHub cron every ~30m. */
export async function GET(request: Request) {
  return run(request);
}

export async function POST(request: Request) {
  return run(request);
}

async function run(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const tick = await runMentorObserveTick({
      limit: Number(process.env.MENTOR_TIMELINE_LIMIT ?? 40),
    });
    return NextResponse.json({
      ok: true,
      via: "cron",
      at: new Date().toISOString(),
      ...tick,
    });
  } catch (error) {
    console.error("[cron/mentor-observe]", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Mentor observe failed" },
      { status: 500 },
    );
  }
}
