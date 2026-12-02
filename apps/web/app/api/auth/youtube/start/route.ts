import { getYoutubeAuthUrl, youtubeOAuthConfigured } from "@clipsey/platforms";
import { NextResponse } from "next/server";

export async function GET(request: Request) {
  if (!youtubeOAuthConfigured()) {
    return NextResponse.json(
      {
        error:
          "Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI in apps/web/.env.local",
      },
      { status: 400 },
    );
  }

  const ownedAccountId = new URL(request.url).searchParams.get("ownedAccountId");
  if (!ownedAccountId) {
    return NextResponse.json({ error: "ownedAccountId is required" }, { status: 400 });
  }

  const url = getYoutubeAuthUrl(ownedAccountId);
  return NextResponse.redirect(url);
}
