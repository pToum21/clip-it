import { getMentorKnowledge } from "@clipsey/agent/mentor-knowledge";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** GET knowledge particles + briefs for the 3D KB view (no OpenAI dependency). */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const ownedAccountId = url.searchParams.get("ownedAccountId") ?? undefined;
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const data = await getMentorKnowledge({
      ownedAccountId,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    return NextResponse.json(
      { ok: true, ...data },
      { headers: { "cache-control": "no-store, no-cache, must-revalidate" } },
    );
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Knowledge load failed" },
      { status: 500 },
    );
  }
}
