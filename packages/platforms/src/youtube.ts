import { createReadStream } from "node:fs";
import { google } from "googleapis";
import type { OAuthTokens } from "@clipsey/db";

function requireEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function youtubeOAuthConfigured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function getYoutubeOAuthClient(
  redirectUri?: string,
): InstanceType<typeof google.auth.OAuth2> {
  return new google.auth.OAuth2(
    requireEnv("GOOGLE_CLIENT_ID"),
    requireEnv("GOOGLE_CLIENT_SECRET"),
    redirectUri ?? process.env.GOOGLE_REDIRECT_URI ?? "http://localhost:3000/api/auth/youtube/callback",
  );
}

export function getYoutubeAuthUrl(state: string) {
  const client = getYoutubeOAuthClient();
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
    ],
    state,
  });
}

export async function exchangeYoutubeCode(code: string) {
  const client = getYoutubeOAuthClient();
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);

  const youtube = google.youtube({ version: "v3", auth: client });
  const channels = await youtube.channels.list({
    part: ["snippet"],
    mine: true,
  });
  const channel = channels.data.items?.[0];

  const oauthTokens: OAuthTokens = {
    accessToken: tokens.access_token ?? "",
    refreshToken: tokens.refresh_token ?? undefined,
    expiryDate: tokens.expiry_date ?? undefined,
    scope: tokens.scope ?? undefined,
    tokenType: tokens.token_type ?? undefined,
  };

  return {
    oauthTokens,
    channelId: channel?.id ?? null,
    handle: channel?.snippet?.customUrl
      ? `@${channel.snippet.customUrl.replace(/^@/, "")}`
      : channel?.snippet?.title
        ? `@${channel.snippet.title.replace(/\s+/g, "")}`
        : null,
    title: channel?.snippet?.title ?? null,
  };
}

export async function publishYoutubeShort(input: {
  tokens: OAuthTokens;
  filePath: string;
  title: string;
  description?: string;
}) {
  const client = getYoutubeOAuthClient();
  client.setCredentials({
    access_token: input.tokens.accessToken,
    refresh_token: input.tokens.refreshToken,
    expiry_date: input.tokens.expiryDate,
    token_type: input.tokens.tokenType,
    scope: input.tokens.scope,
  });

  client.on("tokens", () => {
    // refreshed tokens handled by caller persistence later if needed
  });

  const youtube = google.youtube({ version: "v3", auth: client });
  const res = await youtube.videos.insert({
    part: ["snippet", "status"],
    requestBody: {
      snippet: {
        title: input.title.slice(0, 95),
        description: input.description ?? "Posted via Clipsey",
        categoryId: "20",
      },
      status: {
        privacyStatus: "public",
        selfDeclaredMadeForKids: false,
      },
    },
    media: {
      body: createReadStream(input.filePath),
    },
  });

  return {
    videoId: res.data.id ?? null,
    tokens: {
      accessToken: (client.credentials.access_token as string) ?? input.tokens.accessToken,
      refreshToken: (client.credentials.refresh_token as string | undefined) ?? input.tokens.refreshToken,
      expiryDate: client.credentials.expiry_date ?? input.tokens.expiryDate,
      scope: input.tokens.scope,
      tokenType: input.tokens.tokenType,
    } satisfies OAuthTokens,
  };
}
