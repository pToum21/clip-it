import {
  MENTOR_WATCHLIST_MAX,
  WATCHLIST_MAX,
  agentEvents,
  ownedAccounts,
  sourceAccounts,
  watchlistItems,
} from "@clipsey/db";
import { and, asc, count, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

function maxForOwned(owned: { platform: string; xMentorMode?: number | null }) {
  if (owned.platform === "x" && (owned.xMentorMode ?? 1) === 1) return MENTOR_WATCHLIST_MAX;
  return WATCHLIST_MAX;
}

export async function GET(request: Request) {
  try {
    const ownedAccountId = new URL(request.url).searchParams.get("ownedAccountId");
    if (!ownedAccountId) {
      return NextResponse.json({ error: "ownedAccountId is required" }, { status: 400 });
    }

    const [owned] = await db()
      .select()
      .from(ownedAccounts)
      .where(eq(ownedAccounts.id, ownedAccountId))
      .limit(1);
    if (!owned) {
      return NextResponse.json({ error: "Owned account not found" }, { status: 404 });
    }

    const rows = await db()
      .select({
        id: watchlistItems.id,
        ownedAccountId: watchlistItems.ownedAccountId,
        sourceAccountId: watchlistItems.sourceAccountId,
        createdAt: watchlistItems.createdAt,
        source: sourceAccounts,
      })
      .from(watchlistItems)
      .innerJoin(sourceAccounts, eq(watchlistItems.sourceAccountId, sourceAccounts.id))
      .where(eq(watchlistItems.ownedAccountId, ownedAccountId))
      .orderBy(asc(sourceAccounts.handle));

    return NextResponse.json({ items: rows, max: maxForOwned(owned) });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      ownedAccountId?: unknown;
      sourceAccountId?: unknown;
    };

    if (typeof body.ownedAccountId !== "string" || typeof body.sourceAccountId !== "string") {
      return NextResponse.json(
        { error: "ownedAccountId and sourceAccountId are required" },
        { status: 400 },
      );
    }

    const owned = await db()
      .select()
      .from(ownedAccounts)
      .where(eq(ownedAccounts.id, body.ownedAccountId))
      .limit(1);
    if (owned.length === 0) {
      return NextResponse.json({ error: "Owned account not found" }, { status: 404 });
    }

    const source = await db()
      .select()
      .from(sourceAccounts)
      .where(eq(sourceAccounts.id, body.sourceAccountId))
      .limit(1);
    if (source.length === 0) {
      return NextResponse.json({ error: "Source account not found" }, { status: 404 });
    }

    const max = maxForOwned(owned[0]);
    const [{ value: currentCount }] = await db()
      .select({ value: count() })
      .from(watchlistItems)
      .where(eq(watchlistItems.ownedAccountId, body.ownedAccountId));

    if (Number(currentCount) >= max) {
      return NextResponse.json(
        { error: `Mentor watchlist already has ${max} sources` },
        { status: 400 },
      );
    }

    const [created] = await db()
      .insert(watchlistItems)
      .values({
        ownedAccountId: body.ownedAccountId,
        sourceAccountId: body.sourceAccountId,
      })
      .returning();

    await db().insert(agentEvents).values({
      ownedAccountId: body.ownedAccountId,
      kind: "watchlist",
      message: `added mentor ${source[0].handle} (${Number(currentCount) + 1}/${max})`,
    });

    return NextResponse.json({ item: created }, { status: 201 });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Failed to add watchlist item" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const ownedAccountId = searchParams.get("ownedAccountId");
    const sourceAccountId = searchParams.get("sourceAccountId");

    if (!ownedAccountId || !sourceAccountId) {
      return NextResponse.json(
        { error: "ownedAccountId and sourceAccountId are required" },
        { status: 400 },
      );
    }

    await db()
      .delete(watchlistItems)
      .where(
        and(
          eq(watchlistItems.ownedAccountId, ownedAccountId),
          eq(watchlistItems.sourceAccountId, sourceAccountId),
        ),
      );

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Failed to remove watchlist item" }, { status: 500 });
  }
}
