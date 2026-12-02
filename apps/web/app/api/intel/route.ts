import { computeTrainingIntel } from "@clipsey/agent";
import { NextResponse } from "next/server";

export async function GET(request: Request) {
  try {
    const ownedAccountId = new URL(request.url).searchParams.get("ownedAccountId") ?? undefined;
    const intel = await computeTrainingIntel(ownedAccountId || undefined);
    return NextResponse.json({ ok: true, intel });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Intel unavailable" },
      { status: 503 },
    );
  }
}
