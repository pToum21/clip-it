import { createXPkce, getXAuthUrl, xOAuthConfigured } from "@clipsey/platforms";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

export async function GET(request: Request) {
  if (!xOAuthConfigured()) {
    return NextResponse.redirect(new URL("/accounts?x=config", request.url));
  }

  const ownedAccountId = new URL(request.url).searchParams.get("ownedAccountId");
  if (!ownedAccountId) {
    return NextResponse.json({ error: "ownedAccountId is required" }, { status: 400 });
  }

  const { verifier, challenge } = createXPkce();
  const jar = await cookies();
  jar.set("x_oauth_verifier", verifier, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });

  const url = getXAuthUrl({ state: ownedAccountId, codeChallenge: challenge });
  return NextResponse.redirect(url);
}
