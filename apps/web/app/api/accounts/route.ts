import { ownedAccounts } from "@clipsey/db";
import {
  ACTIVE_PLATFORMS,
  MENTOR_OBSERVE_DAYS,
  type IdentityPack,
  type Platform,
} from "@clipsey/shared";
import { asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

function isPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (ACTIVE_PLATFORMS as readonly string[]).includes(value);
}

export async function GET() {
  try {
    // V2 phase 1: X-only surface (legacy YT/TikTok rows stay in DB but hidden).
    const rows = await db()
      .select()
      .from(ownedAccounts)
      .where(eq(ownedAccounts.platform, "x"))
      .orderBy(asc(ownedAccounts.handle));
    return NextResponse.json({ accounts: rows });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: "Database unavailable. Is Docker Postgres running?" },
      { status: 503 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      platform?: unknown;
      handle?: unknown;
      dailyCap?: unknown;
      identityPack?: Partial<IdentityPack>;
    };

    if (!isPlatform(body.platform) || typeof body.handle !== "string" || !body.handle.trim()) {
      return NextResponse.json({ error: "platform and handle are required" }, { status: 400 });
    }

    const identityPack: IdentityPack = {
      displayName: body.identityPack?.displayName?.trim() || body.handle.trim().toUpperCase(),
      bio: body.identityPack?.bio,
      captionVoice: body.identityPack?.captionVoice ?? "short punchy hooks",
      captionColor: body.identityPack?.captionColor ?? "#f2f0ea",
      cropZoom: body.identityPack?.cropZoom ?? 1.05,
      hookTrimSeconds: body.identityPack?.hookTrimSeconds ?? 0.3,
    };

    const started = body.platform === "x" ? new Date() : null;
    const until =
      started != null
        ? new Date(started.getTime() + MENTOR_OBSERVE_DAYS * 24 * 60 * 60 * 1000)
        : null;

    const [created] = await db()
      .insert(ownedAccounts)
      .values({
        platform: body.platform,
        handle: body.handle.trim(),
        dailyCap: typeof body.dailyCap === "number" ? body.dailyCap : 5,
        identityPack,
        xMentorMode: body.platform === "x" ? 1 : 0,
        actionQueueEnabled: 0,
        observeStartedAt: started,
        observeUntil: until,
      })
      .returning();

    return NextResponse.json({ account: created }, { status: 201 });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Failed to create account" }, { status: 500 });
  }
}
