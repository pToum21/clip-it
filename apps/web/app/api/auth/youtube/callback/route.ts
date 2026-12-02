import { ownedAccounts } from "@clipsey/db";
import { exchangeYoutubeCode, youtubeOAuthConfigured } from "@clipsey/platforms";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const ownedAccountId = searchParams.get("state");
  const err = searchParams.get("error");

  if (err) {
    return NextResponse.redirect(new URL(`/accounts?yt=error&msg=${encodeURIComponent(err)}`, request.url));
  }
  if (!code || !ownedAccountId) {
    return NextResponse.redirect(new URL("/accounts?yt=missing", request.url));
  }
  if (!youtubeOAuthConfigured()) {
    return NextResponse.redirect(new URL("/accounts?yt=config", request.url));
  }

  try {
    const result = await exchangeYoutubeCode(code);
    await db()
      .update(ownedAccounts)
      .set({
        oauthTokens: result.oauthTokens,
        externalChannelId: result.channelId,
        handle: result.handle ?? undefined,
        status: "active",
        updatedAt: new Date(),
      })
      .where(eq(ownedAccounts.id, ownedAccountId));

    return NextResponse.redirect(new URL("/accounts?yt=connected", request.url));
  } catch (error) {
    const msg = error instanceof Error ? error.message : "oauth_failed";
    return NextResponse.redirect(new URL(`/accounts?yt=error&msg=${encodeURIComponent(msg)}`, request.url));
  }
}
