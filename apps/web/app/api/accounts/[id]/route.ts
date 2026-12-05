import { ownedAccounts } from "@clipsey/db";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

/** PATCH autopilot kill switch / confidence gate for an owned account. */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await request.json()) as {
      autopilotEnabled?: boolean;
      autopilotMinConfidence?: number;
    };

    const [existing] = await db()
      .select()
      .from(ownedAccounts)
      .where(eq(ownedAccounts.id, id))
      .limit(1);
    if (!existing) return NextResponse.json({ error: "Account not found" }, { status: 404 });

    const [updated] = await db()
      .update(ownedAccounts)
      .set({
        autopilotEnabled:
          typeof body.autopilotEnabled === "boolean"
            ? body.autopilotEnabled
              ? 1
              : 0
            : existing.autopilotEnabled,
        autopilotMinConfidence:
          typeof body.autopilotMinConfidence === "number"
            ? Math.max(0.4, Math.min(0.95, body.autopilotMinConfidence))
            : existing.autopilotMinConfidence,
        updatedAt: new Date(),
      })
      .where(eq(ownedAccounts.id, id))
      .returning();

    return NextResponse.json({ account: updated });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Failed to update account" }, { status: 500 });
  }
}
