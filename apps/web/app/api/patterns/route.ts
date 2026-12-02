import { patternCards } from "@clipsey/db";
import { desc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET() {
  try {
    const rows = await db()
      .select()
      .from(patternCards)
      .orderBy(desc(patternCards.confidence));
    return NextResponse.json({ patterns: rows });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
  }
}
