import { ownedAccounts } from "@clipsey/db";
import { PLATFORMS, type IdentityPack, type Platform } from "@clipsey/shared";
import { asc } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

function isPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (PLATFORMS as readonly string[]).includes(value);
}

export async function GET() {
  try {
    const rows = await db().select().from(ownedAccounts).orderBy(asc(ownedAccounts.platform));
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

    const [created] = await db()
      .insert(ownedAccounts)
      .values({
        platform: body.platform,
        handle: body.handle.trim(),
        dailyCap: typeof body.dailyCap === "number" ? body.dailyCap : 5,
        identityPack,
      })
      .returning();

    return NextResponse.json({ account: created }, { status: 201 });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Failed to create account" }, { status: 500 });
  }
}
