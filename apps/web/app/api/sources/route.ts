import { inferNicheTags, mergeNicheTags } from "@clipsey/agent";
import { sourceAccounts } from "@clipsey/db";
import { listPlatformVideos } from "@clipsey/media";
import { PLATFORMS, type Platform } from "@clipsey/shared";
import { and, asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

function isPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (PLATFORMS as readonly string[]).includes(value);
}

function normalizeHandle(handle: string) {
  const trimmed = handle.trim().toLowerCase();
  if (!trimmed) return trimmed;
  return trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
}

async function reviewNiches(platform: Platform, handle: string, manual: string[]) {
  let titles: string[] = [];

  if (platform === "youtube" || platform === "x") {
    try {
      const videos = await listPlatformVideos(platform, handle, 12);
      titles = videos.map((v) => v.title).filter(Boolean);
    } catch (error) {
      console.warn(`[niche-review] ${platform} peek failed for ${handle}`, error);
    }
  }

  const inferred = inferNicheTags({ handle, titles, platform });
  return {
    nicheTags: mergeNicheTags(manual, inferred),
    inferred,
    titlesSampled: titles.length,
  };
}

export async function GET() {
  try {
    const rows = await db().select().from(sourceAccounts).orderBy(asc(sourceAccounts.handle));
    return NextResponse.json({ sources: rows });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      platform?: unknown;
      handle?: unknown;
      nicheTags?: unknown;
    };

    if (!isPlatform(body.platform) || typeof body.handle !== "string" || !body.handle.trim()) {
      return NextResponse.json({ error: "platform and handle are required" }, { status: 400 });
    }

    const handle = normalizeHandle(body.handle);
    const manual = Array.isArray(body.nicheTags)
      ? body.nicheTags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
      : [];

    const existing = await db()
      .select()
      .from(sourceAccounts)
      .where(and(eq(sourceAccounts.platform, body.platform), eq(sourceAccounts.handle, handle)))
      .limit(1);

    if (existing[0]) {
      // Re-run niche review on re-add so creator tags can improve over time
      const review = await reviewNiches(body.platform, handle, manual);
      const [updated] = await db()
        .update(sourceAccounts)
        .set({ nicheTags: review.nicheTags })
        .where(eq(sourceAccounts.id, existing[0].id))
        .returning();
      return NextResponse.json({
        source: updated,
        existed: true,
        nicheReview: { inferred: review.inferred, titlesSampled: review.titlesSampled },
      });
    }

    const review = await reviewNiches(body.platform, handle, manual);

    const [created] = await db()
      .insert(sourceAccounts)
      .values({
        platform: body.platform,
        handle,
        nicheTags: review.nicheTags,
      })
      .returning();

    return NextResponse.json(
      {
        source: created,
        existed: false,
        nicheReview: { inferred: review.inferred, titlesSampled: review.titlesSampled },
      },
      { status: 201 },
    );
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to create source" },
      { status: 500 },
    );
  }
}
