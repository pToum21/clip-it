import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { OAuthTokens } from "@clipsey/db";

const X_AUTH = "https://twitter.com/i/oauth2/authorize";
const X_TOKEN = "https://api.x.com/2/oauth2/token";
const X_API = "https://api.x.com";

const X_SCOPES = [
  "tweet.read",
  "tweet.write",
  "users.read",
  "media.write",
  "offline.access",
].join(" ");

function requireEnv(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function xOAuthConfigured() {
  return Boolean(process.env.X_CLIENT_ID?.trim() && process.env.X_CLIENT_SECRET?.trim());
}

export function getXRedirectUri() {
  const explicit = process.env.X_REDIRECT_URI?.trim();
  if (explicit) return explicit;
  const app = process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, "");
  if (app) return `${app}/api/auth/x/callback`;
  return "http://localhost:3000/api/auth/x/callback";
}

function base64Url(buf: Buffer) {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function createXPkce() {
  const verifier = base64Url(randomBytes(32));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function getXAuthUrl(input: { state: string; codeChallenge: string }) {
  const clientId = requireEnv("X_CLIENT_ID");
  const redirectUri = getXRedirectUri();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: X_SCOPES,
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
  });
  return `${X_AUTH}?${params.toString()}`;
}

function basicAuthHeader() {
  const id = requireEnv("X_CLIENT_ID");
  const secret = requireEnv("X_CLIENT_SECRET");
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

async function tokenRequest(body: URLSearchParams) {
  const res = await fetch(X_TOKEN, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(
      `X token error ${res.status}: ${JSON.stringify(json).slice(0, 300)}`,
    );
  }
  return json;
}

function tokensFromResponse(json: Record<string, unknown>, prev?: OAuthTokens): OAuthTokens {
  const accessToken = String(json.access_token ?? "");
  if (!accessToken) throw new Error("X token response missing access_token");
  const expiresIn = Number(json.expires_in ?? 0);
  return {
    accessToken,
    refreshToken:
      (typeof json.refresh_token === "string" ? json.refresh_token : undefined) ??
      prev?.refreshToken,
    expiryDate: expiresIn > 0 ? Date.now() + expiresIn * 1000 : prev?.expiryDate,
    scope: typeof json.scope === "string" ? json.scope : prev?.scope,
    tokenType: typeof json.token_type === "string" ? json.token_type : "bearer",
  };
}

export async function exchangeXCode(input: { code: string; codeVerifier: string }) {
  const json = await tokenRequest(
    new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: getXRedirectUri(),
      code_verifier: input.codeVerifier,
    }),
  );
  const oauthTokens = tokensFromResponse(json);
  const me = await xFetchJson<{ data?: { id?: string; username?: string; name?: string } }>(
    "/2/users/me?user.fields=username,name",
    oauthTokens.accessToken,
  );
  return {
    oauthTokens,
    userId: me.data?.id ?? null,
    handle: me.data?.username ? `@${me.data.username}` : null,
    title: me.data?.name ?? null,
  };
}

export async function refreshXTokens(tokens: OAuthTokens): Promise<OAuthTokens> {
  if (!tokens.refreshToken) return tokens;
  if (tokens.expiryDate && tokens.expiryDate > Date.now() + 60_000) return tokens;
  try {
    const json = await tokenRequest(
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refreshToken,
      }),
    );
    return tokensFromResponse(json, tokens);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/invalid_request|invalid_grant|invalid.*token/i.test(msg)) {
      throw new Error(
        "X OAuth refresh failed — reconnect X on /ACCOUNTS (token expired or revoked). " +
          "Local observe also needs X_CLIENT_ID / X_CLIENT_SECRET in apps/web/.env.local matching the app that issued the token.",
      );
    }
    throw err;
  }
}

async function xFetchJson<T>(
  path: string,
  accessToken: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${X_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let json: unknown = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  if (!res.ok) {
    // Put status + body first — long query paths used to bury the real error in UI logs.
    const shortPath = path.split("?")[0] ?? path;
    let detail = text.slice(0, 280);
    try {
      const body = JSON.parse(text) as {
        title?: string;
        detail?: string;
        status?: number;
      };
      if (body.title || body.detail) {
        detail = [body.title, body.detail].filter(Boolean).join(" — ");
      }
      if (res.status === 402 || /credits.?depleted/i.test(detail)) {
        detail =
          "X API credits depleted — top up or wait for reset at https://console.x.com";
      }
    } catch {
      /* keep raw slice */
    }
    throw new Error(`X API ${res.status} ${shortPath}: ${detail}`);
  }
  return json as T;
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

/** Chunked video upload + create post. Returns post id. */
export async function publishXVideo(input: {
  tokens: OAuthTokens;
  filePath: string;
  text: string;
}) {
  let tokens = await refreshXTokens(input.tokens);
  const file = await readFile(input.filePath);
  const totalBytes = file.byteLength;
  if (totalBytes < 1) throw new Error("empty render file");

  const init = await xFetchJson<{ data?: { id?: string } }>(
    "/2/media/upload/initialize",
    tokens.accessToken,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        media_type: "video/mp4",
        total_bytes: totalBytes,
        media_category: "tweet_video",
      }),
    },
  );
  const mediaId = init.data?.id;
  if (!mediaId) throw new Error("X media initialize returned no id");

  const chunkSize = 4 * 1024 * 1024; // 4MB
  let segmentIndex = 0;
  for (let offset = 0; offset < totalBytes; offset += chunkSize) {
    const chunk = file.subarray(offset, Math.min(offset + chunkSize, totalBytes));
    const form = new FormData();
    form.append("segment_index", String(segmentIndex));
    form.append(
      "media",
      new Blob([new Uint8Array(chunk)], { type: "application/octet-stream" }),
      `chunk${segmentIndex}.mp4`,
    );
    const appendRes = await fetch(`${X_API}/2/media/upload/${mediaId}/append`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
      body: form,
    });
    if (!appendRes.ok) {
      const t = await appendRes.text();
      throw new Error(`X media append failed ${appendRes.status}: ${t.slice(0, 300)}`);
    }
    segmentIndex += 1;
  }

  const finalized = await xFetchJson<{
    data?: {
      id?: string;
      processing_info?: { state?: string; check_after_secs?: number; error?: unknown };
    };
  }>(`/2/media/upload/${mediaId}/finalize`, tokens.accessToken, { method: "POST" });

  let info = finalized.data?.processing_info;
  const started = Date.now();
  while (info && info.state !== "succeeded") {
    if (info.state === "failed") {
      throw new Error(`X media processing failed: ${JSON.stringify(info.error ?? info)}`);
    }
    if (Date.now() - started > 180_000) {
      throw new Error("X media processing timed out");
    }
    const waitSec = Math.max(1, Number(info.check_after_secs ?? 2));
    await sleep(waitSec * 1000);
    tokens = await refreshXTokens(tokens);
    const status = await xFetchJson<{
      data?: {
        processing_info?: { state?: string; check_after_secs?: number; error?: unknown };
      };
    }>(
      `/2/media/upload?command=STATUS&media_id=${encodeURIComponent(mediaId)}`,
      tokens.accessToken,
    );
    info = status.data?.processing_info;
    if (!info) break;
  }

  tokens = await refreshXTokens(tokens);
  const text = input.text.trim().slice(0, 270) || "clip";
  const tweet = await xFetchJson<{ data?: { id?: string } }>(
    "/2/tweets",
    tokens.accessToken,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        media: { media_ids: [mediaId] },
      }),
    },
  );

  return {
    postId: tweet.data?.id ?? null,
    tokens,
  };
}

/** Create a text tweet, reply, quote, or retweet. */
export async function publishXAction(input: {
  tokens: OAuthTokens;
  kind: "post" | "reply" | "repost" | "quote";
  text?: string | null;
  targetExternalId?: string | null;
}) {
  let tokens = await refreshXTokens(input.tokens);
  const text = input.text?.trim().slice(0, 280) || "";

  if (input.kind === "repost") {
    const targetId = input.targetExternalId?.trim();
    if (!targetId) throw new Error("targetExternalId required for repost");
    const me = await xFetchJson<{ data?: { id?: string } }>("/2/users/me", tokens.accessToken);
    const userId = me.data?.id;
    if (!userId) throw new Error("Could not resolve X user id for repost");
    await xFetchJson<{ data?: { id?: string; retweeted?: boolean } }>(
      `/2/users/${userId}/retweets`,
      tokens.accessToken,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tweet_id: targetId }),
      },
    );
    return { postId: targetId, tokens };
  }

  if (input.kind === "post") {
    if (!text) throw new Error("draft text required for post");
    const tweet = await xFetchJson<{ data?: { id?: string } }>(
      "/2/tweets",
      tokens.accessToken,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      },
    );
    return { postId: tweet.data?.id ?? null, tokens };
  }

  if (input.kind === "reply") {
    const targetId = input.targetExternalId?.trim();
    if (!targetId) throw new Error("targetExternalId required for reply");
    if (!text) throw new Error("draft text required for reply");
    const tweet = await xFetchJson<{ data?: { id?: string } }>(
      "/2/tweets",
      tokens.accessToken,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          reply: { in_reply_to_tweet_id: targetId },
        }),
      },
    );
    return { postId: tweet.data?.id ?? null, tokens };
  }

  // quote
  const targetId = input.targetExternalId?.trim();
  if (!targetId) throw new Error("targetExternalId required for quote");
  if (!text) throw new Error("draft text required for quote");
  const tweet = await xFetchJson<{ data?: { id?: string } }>(
    "/2/tweets",
    tokens.accessToken,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        quote_tweet_id: targetId,
      }),
    },
  );
  return { postId: tweet.data?.id ?? null, tokens };
}

export type XPostMetrics = {
  likeCount?: number;
  replyCount?: number;
  repostCount?: number;
  quoteCount?: number;
  impressionCount?: number;
  bookmarkCount?: number;
};

export type MentorTimelineTweet = {
  id: string;
  text: string;
  createdAt?: string;
  kind: "post" | "reply" | "repost" | "quote";
  hasMedia: boolean;
  metrics: XPostMetrics;
  parentId?: string;
  parentAuthorId?: string;
  parentText?: string;
  parentHasMedia?: boolean;
  parentMetrics?: XPostMetrics;
  conversationId?: string;
};

function mapPublicMetrics(m?: {
  like_count?: number;
  reply_count?: number;
  retweet_count?: number;
  quote_count?: number;
  impression_count?: number;
  bookmark_count?: number;
}): XPostMetrics {
  if (!m) return {};
  return {
    likeCount: typeof m.like_count === "number" ? m.like_count : undefined,
    replyCount: typeof m.reply_count === "number" ? m.reply_count : undefined,
    repostCount: typeof m.retweet_count === "number" ? m.retweet_count : undefined,
    quoteCount: typeof m.quote_count === "number" ? m.quote_count : undefined,
    impressionCount:
      typeof m.impression_count === "number" ? m.impression_count : undefined,
    bookmarkCount: typeof m.bookmark_count === "number" ? m.bookmark_count : undefined,
  };
}

/** Resolve @handle → user id via X API. */
export async function lookupXUserByUsername(input: {
  tokens: OAuthTokens;
  username: string;
}): Promise<{ userId: string; username: string; tokens: OAuthTokens }> {
  let tokens = await refreshXTokens(input.tokens);
  const clean = input.username.replace(/^@/, "").trim();
  const json = await xFetchJson<{
    data?: { id?: string; username?: string };
  }>(
    `/2/users/by/username/${encodeURIComponent(clean)}?user.fields=username`,
    tokens.accessToken,
  );
  const userId = json.data?.id;
  const username = json.data?.username ?? clean;
  if (!userId) throw new Error(`X user @${clean} not found`);
  return { userId, username, tokens };
}

/**
 * Recent timeline for a mentor account (posts, replies, reposts, quotes).
 * Uses the owned account's user OAuth token (tweet.read).
 */
export async function fetchXMentorTimeline(input: {
  tokens: OAuthTokens;
  userId: string;
  maxResults?: number;
  /** Only tweets newer than this id (skips re-downloading known timeline). */
  sinceId?: string;
}): Promise<{ tweets: MentorTimelineTweet[]; tokens: OAuthTokens }> {
  let tokens = await refreshXTokens(input.tokens);
  const maxResults = Math.min(100, Math.max(5, input.maxResults ?? 40));
  const params = new URLSearchParams({
    max_results: String(maxResults),
    "tweet.fields":
      "created_at,public_metrics,referenced_tweets,attachments,conversation_id,in_reply_to_user_id",
    expansions: "referenced_tweets.id,attachments.media_keys,referenced_tweets.id.author_id",
    "media.fields": "type",
    "user.fields": "username",
  });
  if (input.sinceId?.trim()) {
    params.set("since_id", input.sinceId.trim());
  }
  const json = await xFetchJson<{
    data?: Array<{
      id: string;
      text?: string;
      created_at?: string;
      conversation_id?: string;
      in_reply_to_user_id?: string;
      public_metrics?: {
        like_count?: number;
        reply_count?: number;
        retweet_count?: number;
        quote_count?: number;
        impression_count?: number;
        bookmark_count?: number;
      };
      attachments?: { media_keys?: string[] };
      referenced_tweets?: Array<{ type: string; id: string }>;
    }>;
    includes?: {
      tweets?: Array<{
        id: string;
        text?: string;
        author_id?: string;
        public_metrics?: {
          like_count?: number;
          reply_count?: number;
          retweet_count?: number;
          quote_count?: number;
          impression_count?: number;
          bookmark_count?: number;
        };
        attachments?: { media_keys?: string[] };
      }>;
      media?: Array<{ media_key?: string; type?: string }>;
    };
  }>(`/2/users/${encodeURIComponent(input.userId)}/tweets?${params}`, tokens.accessToken);

  const parentById = new Map(
    (json.includes?.tweets ?? []).map((t) => [t.id, t] as const),
  );
  const mediaKeys = new Set(
    (json.includes?.media ?? [])
      .filter((m) => m.type === "video" || m.type === "animated_gif" || m.type === "photo")
      .map((m) => m.media_key)
      .filter(Boolean) as string[],
  );

  const tweets: MentorTimelineTweet[] = [];
  for (const row of json.data ?? []) {
    const refs = row.referenced_tweets ?? [];
    const isRepost = refs.some((r) => r.type === "retweeted");
    const isQuote = refs.some((r) => r.type === "quoted");
    const isReply =
      Boolean(row.in_reply_to_user_id) || refs.some((r) => r.type === "replied_to");
    let kind: MentorTimelineTweet["kind"] = "post";
    if (isRepost) kind = "repost";
    else if (isQuote) kind = "quote";
    else if (isReply) kind = "reply";

    const parentRef = refs.find(
      (r) => r.type === "quoted" || r.type === "replied_to" || r.type === "retweeted",
    );
    const parent = parentRef ? parentById.get(parentRef.id) : undefined;
    const ownMedia =
      (row.attachments?.media_keys ?? []).some((k) => mediaKeys.has(k)) ||
      (row.attachments?.media_keys?.length ?? 0) > 0;

    tweets.push({
      id: row.id,
      text: row.text ?? "",
      createdAt: row.created_at,
      kind,
      hasMedia: ownMedia,
      metrics: mapPublicMetrics(row.public_metrics),
      parentId: parent?.id ?? parentRef?.id,
      parentAuthorId: parent?.author_id,
      parentText: parent?.text,
      parentHasMedia: (parent?.attachments?.media_keys?.length ?? 0) > 0,
      parentMetrics: mapPublicMetrics(parent?.public_metrics),
      conversationId: row.conversation_id,
    });
  }

  return { tweets, tokens };
}

export type HomeTimelineTweet = {
  id: string;
  text: string;
  authorId?: string;
  authorHandle?: string;
  authorName?: string;
  createdAt?: string;
  hasMedia: boolean;
  metrics: XPostMetrics;
  conversationId?: string;
};

/**
 * Home timeline for the authenticated user (accounts they follow).
 * GET /2/users/:id/timelines/reverse_chronological
 */
export async function fetchXHomeTimeline(input: {
  tokens: OAuthTokens;
  maxResults?: number;
}): Promise<{ tweets: HomeTimelineTweet[]; userId: string; tokens: OAuthTokens }> {
  let tokens = await refreshXTokens(input.tokens);
  const me = await xFetchJson<{ data?: { id?: string; username?: string } }>(
    "/2/users/me?user.fields=username",
    tokens.accessToken,
  );
  const userId = me.data?.id;
  if (!userId) throw new Error("Could not resolve X user id for home timeline");

  const maxResults = Math.min(100, Math.max(5, input.maxResults ?? 40));
  const params = new URLSearchParams({
    max_results: String(maxResults),
    "tweet.fields": "created_at,public_metrics,attachments,conversation_id,author_id,lang",
    expansions: "author_id,attachments.media_keys",
    "media.fields": "type",
    "user.fields": "username,name",
  });

  const json = await xFetchJson<{
    data?: Array<{
      id: string;
      text?: string;
      created_at?: string;
      conversation_id?: string;
      author_id?: string;
      lang?: string;
      public_metrics?: {
        like_count?: number;
        reply_count?: number;
        retweet_count?: number;
        quote_count?: number;
        impression_count?: number;
        bookmark_count?: number;
      };
      attachments?: { media_keys?: string[] };
    }>;
    includes?: {
      users?: Array<{ id: string; username?: string; name?: string }>;
      media?: Array<{ media_key?: string; type?: string }>;
    };
  }>(
    `/2/users/${encodeURIComponent(userId)}/timelines/reverse_chronological?${params}`,
    tokens.accessToken,
  );

  const users = new Map((json.includes?.users ?? []).map((u) => [u.id, u] as const));
  const mediaKeys = new Set(
    (json.includes?.media ?? [])
      .filter((m) => m.type === "video" || m.type === "animated_gif" || m.type === "photo")
      .map((m) => m.media_key)
      .filter(Boolean) as string[],
  );

  const myUsername = (me.data?.username ?? "").toLowerCase();
  const tweets: HomeTimelineTweet[] = [];
  for (const row of json.data ?? []) {
    const author = row.author_id ? users.get(row.author_id) : undefined;
    const handle = author?.username ?? undefined;
    // Skip own tweets — not engagement targets
    if (handle && handle.toLowerCase() === myUsername) continue;
    if (row.author_id && row.author_id === userId) continue;

    const hasMedia =
      (row.attachments?.media_keys ?? []).some((k) => mediaKeys.has(k)) ||
      (row.attachments?.media_keys?.length ?? 0) > 0;

    tweets.push({
      id: row.id,
      text: row.text ?? "",
      authorId: row.author_id,
      authorHandle: handle,
      authorName: author?.name,
      createdAt: row.created_at,
      hasMedia,
      metrics: mapPublicMetrics(row.public_metrics),
      conversationId: row.conversation_id,
    });
  }

  return { tweets, userId, tokens };
}

/** Public metrics for a posted tweet/X status. */
export async function fetchXPostMetrics(input: {
  tokens: OAuthTokens;
  postId: string;
}): Promise<{ metrics: XPostMetrics; tokens: OAuthTokens }> {
  let tokens = await refreshXTokens(input.tokens);
  const json = await xFetchJson<{
    data?: {
      public_metrics?: {
        like_count?: number;
        reply_count?: number;
        retweet_count?: number;
        quote_count?: number;
        impression_count?: number;
        bookmark_count?: number;
      };
    };
  }>(
    `/2/tweets/${encodeURIComponent(input.postId)}?tweet.fields=public_metrics`,
    tokens.accessToken,
  );
  const m = json.data?.public_metrics ?? {};
  return {
    tokens,
    metrics: {
      likeCount: typeof m.like_count === "number" ? m.like_count : undefined,
      replyCount: typeof m.reply_count === "number" ? m.reply_count : undefined,
      repostCount: typeof m.retweet_count === "number" ? m.retweet_count : undefined,
      quoteCount: typeof m.quote_count === "number" ? m.quote_count : undefined,
      impressionCount:
        typeof m.impression_count === "number" ? m.impression_count : undefined,
      bookmarkCount: typeof m.bookmark_count === "number" ? m.bookmark_count : undefined,
    },
  };
}
