import { ownedAccounts } from "@clipsey/db";
import { exchangeXCode, xOAuthConfigured } from "@clipsey/platforms";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const ownedAccountId = searchParams.get("state");
  const err = searchParams.get("error");

  if (err) {
    return NextResponse.redirect(
      new URL(`/accounts?x=error&msg=${encodeURIComponent(err)}`, request.url),
    );
  }
  if (!code || !ownedAccountId) {
    return NextResponse.redirect(new URL("/accounts?x=missing", request.url));
  }
  if (!xOAuthConfigured()) {
    return NextResponse.redirect(new URL("/accounts?x=config", request.url));
  }

  const jar = await cookies();
  const verifier = jar.get("x_oauth_verifier")?.value;
  jar.delete("x_oauth_verifier");
  if (!verifier) {
    return NextResponse.redirect(
      new URL("/accounts?x=error&msg=missing_pkce_verifier", request.url),
    );
  }

  try {
    const result = await exchangeXCode({ code, codeVerifier: verifier });
    await db()
      .update(ownedAccounts)
      .set({
        oauthTokens: result.oauthTokens,
        externalChannelId: result.userId,
        handle: result.handle ?? undefined,
        status: "active",
        updatedAt: new Date(),
      })
      .where(eq(ownedAccounts.id, ownedAccountId));

    return NextResponse.redirect(new URL("/accounts?x=connected", request.url));
  } catch (error) {
    const msg = error instanceof Error ? error.message : "oauth_failed";
    return NextResponse.redirect(
      new URL(`/accounts?x=error&msg=${encodeURIComponent(msg)}`, request.url),
    );
  }
}
