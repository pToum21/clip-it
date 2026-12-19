export type TopTwitchClip = {
  rank: number;
  clipId: string;
  channel: string;
  title: string;
  views: number | null;
  durationSeconds: number | null;
  createdLabel: string | null;
  language: string | null;
  game: string | null;
  clipUrl: string;
  thumbnailUrl: string | null;
};

type TwitchClip = {
  id: string;
  url?: string;
  broadcaster_name?: string;
  title?: string;
  view_count?: number;
  created_at?: string;
  language?: string;
  game_id?: string;
  duration?: number;
  thumbnail_url?: string;
};

type TokenCache = { token: string; expiresAt: number };

let tokenCache: TokenCache | null = null;
let clipCache: { at: number; clips: TopTwitchClip[] } | null = null;
const CACHE_MS = Number(process.env.TWITCH_CLIPS_CACHE_MS ?? 20 * 60_000);

/** Just Chatting — where most viral streamer clips land. */
const JUST_CHATTING_GAME_ID = "509658";

export function twitchClipsConfigured() {
  return Boolean(
    process.env.TWITCH_CLIENT_ID?.trim() && process.env.TWITCH_CLIENT_SECRET?.trim(),
  );
}

function requireTwitchCreds() {
  const clientId = process.env.TWITCH_CLIENT_ID?.trim() || "";
  const clientSecret = process.env.TWITCH_CLIENT_SECRET?.trim() || "";
  if (!clientId || !clientSecret) {
    throw new Error(
      "Set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET to pull top Twitch clips (free app at https://dev.twitch.tv/console/apps).",
    );
  }
  return { clientId, clientSecret };
}

async function getAppToken() {
  if (tokenCache && Date.now() < tokenCache.expiresAt) return tokenCache.token;
  const { clientId, clientSecret } = requireTwitchCreds();
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "client_credentials",
  });
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    message?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new Error(json.message || `Twitch app token failed (${res.status})`);
  }
  tokenCache = {
    token: json.access_token,
    expiresAt: Date.now() + Math.max(60, (json.expires_in ?? 3600) - 120) * 1000,
  };
  return tokenCache.token;
}

async function helix<T>(path: string): Promise<T> {
  const { clientId } = requireTwitchCreds();
  const token = await getAppToken();
  const res = await fetch(`https://api.twitch.tv/helix${path}`, {
    headers: {
      "Client-Id": clientId,
      Authorization: `Bearer ${token}`,
    },
  });
  const json = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) {
    throw new Error(json.message || `Twitch API ${path} failed (${res.status})`);
  }
  return json;
}

function clipUrl(clip: TwitchClip) {
  if (clip.url?.includes("twitch.tv")) return clip.url;
  return `https://clips.twitch.tv/${clip.id}`;
}

/**
 * Top English Twitch clips from the last 7 days, ranked by views.
 * Uses official Helix Get Clips — no Streams Charts scrape / Cloudflare check.
 */
export async function listTopTwitchClips(opts?: {
  limit?: number;
  force?: boolean;
  days?: number;
  language?: string;
}): Promise<TopTwitchClip[]> {
  const limit = Math.min(40, Math.max(1, opts?.limit ?? 20));
  if (!opts?.force && clipCache && Date.now() - clipCache.at < CACHE_MS && clipCache.clips.length) {
    return clipCache.clips.slice(0, limit);
  }

  const days = Math.min(14, Math.max(1, opts?.days ?? 7));
  const language = (opts?.language ?? process.env.TWITCH_CLIPS_LANGUAGE ?? "en").toLowerCase();
  const startedAt = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  const topGames = await helix<{ data?: Array<{ id: string; name?: string }> }>(
    "/games/top?first=12",
  );
  const gameName = new Map<string, string>();
  const gameIds: string[] = [JUST_CHATTING_GAME_ID];
  gameName.set(JUST_CHATTING_GAME_ID, "Just Chatting");
  for (const game of topGames.data ?? []) {
    if (!game.id) continue;
    if (game.name) gameName.set(game.id, game.name);
    if (!gameIds.includes(game.id)) gameIds.push(game.id);
  }

  const byId = new Map<string, TwitchClip>();
  for (const gameId of gameIds.slice(0, 14)) {
    const params = new URLSearchParams({
      game_id: gameId,
      started_at: startedAt,
      first: "100",
    });
    try {
      const page = await helix<{ data?: TwitchClip[] }>(`/clips?${params}`);
      for (const clip of page.data ?? []) {
        if (!clip.id) continue;
        const prev = byId.get(clip.id);
        if (!prev || (clip.view_count ?? 0) > (prev.view_count ?? 0)) byId.set(clip.id, clip);
      }
    } catch (err) {
      console.warn(
        `[twitch-clips] game ${gameId} failed`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  const ranked = [...byId.values()]
    .filter((clip) => {
      const lang = (clip.language ?? "").toLowerCase();
      if (!language) return true;
      return lang === language || lang.startsWith(`${language}-`);
    })
    .sort((a, b) => (b.view_count ?? 0) - (a.view_count ?? 0))
    .slice(0, Math.max(limit, 20));

  const clips: TopTwitchClip[] = ranked.map((clip, idx) => ({
    rank: idx + 1,
    clipId: clip.id,
    channel: clip.broadcaster_name ?? "",
    title: (clip.title ?? clip.id).trim(),
    views: typeof clip.view_count === "number" ? clip.view_count : null,
    durationSeconds: typeof clip.duration === "number" ? Math.round(clip.duration) : null,
    createdLabel: clip.created_at ?? null,
    language: clip.language ?? null,
    game: clip.game_id ? gameName.get(clip.game_id) ?? null : null,
    clipUrl: clipUrl(clip),
    thumbnailUrl: clip.thumbnail_url
      ? clip.thumbnail_url.replace("%{width}", "480").replace("%{height}", "272")
      : null,
  }));

  clipCache = { at: Date.now(), clips };
  console.log(`[twitch-clips] listed ${clips.length} clips`);
  return clips.slice(0, limit);
}
