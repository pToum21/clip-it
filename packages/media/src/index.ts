import { mkdir, access, readdir, writeFile, unlink, copyFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import type { IdentityPack } from "@clipsey/shared";

export * from "./storage";

export function mediaRoot(cwd = process.cwd()) {
  const raw = process.env.MEDIA_ROOT ?? path.join(cwd, "media-data");
  // Guard: Git Bash on Windows rewrites "/tmp/..." → "C:/Users/.../Temp/..." when
  // setting Railway env vars. Linux ffmpeg then treats "C:" as a protocol and dies.
  if (process.platform !== "win32" && /^[A-Za-z]:[\\/]/.test(raw)) {
    console.warn(
      `[clipsey-media] MEDIA_ROOT looks like a Windows path on ${process.platform} (${raw}); falling back to /tmp/clipsey-media`,
    );
    return "/tmp/clipsey-media";
  }
  return raw;
}

async function ensureDir(dir: string) {
  await mkdir(dir, { recursive: true });
}

const cookiesFilePromises = new Map<string, Promise<string | null>>();

type CookieKind = "youtube" | "x";

function cookieEnvFor(kind: CookieKind) {
  if (kind === "x") {
    return {
      file: process.env.X_COOKIES_FILE?.trim() || process.env.TWITTER_COOKIES_FILE?.trim(),
      raw:
        process.env.X_COOKIES?.trim() ||
        process.env.TWITTER_COOKIES?.trim() ||
        // Shared Netscape jar often includes both youtube + x domains
        process.env.YOUTUBE_COOKIES?.trim() ||
        process.env.SOCIAL_COOKIES?.trim(),
      diskName: "x-cookies.txt",
    };
  }
  return {
    file: process.env.YOUTUBE_COOKIES_FILE?.trim() || process.env.SOCIAL_COOKIES_FILE?.trim(),
    raw: process.env.YOUTUBE_COOKIES?.trim() || process.env.SOCIAL_COOKIES?.trim(),
    diskName: "youtube-cookies.txt",
  };
}

/**
 * Resolve Netscape cookies for yt-dlp / gallery-dl.
 * X can reuse YOUTUBE_COOKIES if that jar also has .x.com / .twitter.com rows.
 */
async function resolveCookiesFile(kind: CookieKind): Promise<string | null> {
  const cfg = cookieEnvFor(kind);
  if (cfg.file) {
    try {
      await access(cfg.file);
      return cfg.file;
    } catch {
      console.warn(`[clipsey-media] cookies file not readable: ${cfg.file}`);
    }
  }
  if (!cfg.raw) return null;

  const key = `${kind}:${cfg.diskName}`;
  let pending = cookiesFilePromises.get(key);
  if (!pending) {
    pending = (async () => {
      const dir = path.join(mediaRoot(), ".secrets");
      await ensureDir(dir);
      const file = path.join(dir, cfg.diskName);
      const body = cfg.raw!.includes("\n") ? cfg.raw! : cfg.raw!.replace(/\\n/g, "\n");
      await writeFile(file, body.endsWith("\n") ? body : `${body}\n`, "utf8");
      return file;
    })().catch((err) => {
      cookiesFilePromises.delete(key);
      console.warn(`[clipsey-media] failed to write ${kind} cookies:`, err);
      return null;
    });
    cookiesFilePromises.set(key, pending);
  }
  return pending;
}

function isYoutubeUrl(url: string) {
  return /(?:youtube\.com|youtu\.be)/i.test(url);
}

function isXStatusUrl(url: string) {
  return /(?:twitter|x)\.com/i.test(url);
}

/**
 * Normalize proxy entries to a URL yt-dlp / gallery-dl accept.
 * Accepts `http://user:pass@host:port` or `host:port:user:pass`.
 */
function normalizeProxyEntry(entry: string): string {
  const raw = entry.trim();
  if (!raw) return raw;
  if (/^(?:https?|socks5h?):\/\//i.test(raw)) return raw;
  const parts = raw.split(":");
  if (parts.length >= 4) {
    const host = parts[0];
    const port = parts[1];
    const user = parts[2];
    const pass = parts.slice(3).join(":");
    return `http://${user}:${pass}@${host}:${port}`;
  }
  return raw;
}

/**
 * Residential / media proxy for ALL social fetches (YouTube + X listing/download).
 * Prefer MEDIA_PROXY_POOL (one sticky session per call) so concurrent jobs don't
 * share a single exit. Falls back to MEDIA_PROXY / YOUTUBE_PROXY / HTTP(S)_PROXY.
 */
function mediaProxyUrl(): string | null {
  const poolRaw =
    process.env.MEDIA_PROXY_POOL?.trim() || process.env.YOUTUBE_PROXY_POOL?.trim() || "";
  if (poolRaw) {
    const entries = poolRaw
      .split(/[\n,]+/)
      .map((s) => normalizeProxyEntry(s))
      .filter(Boolean);
    if (entries.length > 0) {
      return entries[Math.floor(Math.random() * entries.length)]!;
    }
  }
  const single =
    process.env.MEDIA_PROXY?.trim() ||
    process.env.YOUTUBE_PROXY?.trim() ||
    process.env.HTTPS_PROXY?.trim() ||
    process.env.HTTP_PROXY?.trim() ||
    null;
  return single ? normalizeProxyEntry(single) : null;
}

/** @deprecated use mediaProxyUrl — kept name for older call sites */
function youtubeProxyUrl() {
  return mediaProxyUrl();
}

function potProviderBaseUrl() {
  const explicit = process.env.POT_PROVIDER_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const port = process.env.POT_PROVIDER_PORT?.trim() || "4416";
  return `http://127.0.0.1:${port}`;
}

/** Shared yt-dlp flags (cookies + soft rate limit; YouTube-specific args when needed). */
async function ytdlpSiteArgs(videoUrl?: string): Promise<string[]> {
  const kind: CookieKind = videoUrl && isXStatusUrl(videoUrl) ? "x" : "youtube";
  const args: string[] = [
    "--js-runtimes",
    "deno",
    "--js-runtimes",
    "node",
    "--sleep-requests",
    "1",
    // Don't hang forever on a stalled CDN socket / retry forever.
    "--socket-timeout",
    "20",
    "--retries",
    "2",
    "--fragment-retries",
    "2",
    "--retry-sleep",
    "1",
  ];

  // Always tunnel social traffic (YT + X) through the residential proxy when set.
  const proxy = mediaProxyUrl();
  if (proxy) {
    args.push("--proxy", proxy);
  }

  const cookies = await resolveCookiesFile(kind);
  if (!videoUrl || isYoutubeUrl(videoUrl)) {
    // mweb + web_safari work well with bgutil PO tokens; keep web when cookies exist.
    const clients = cookies
      ? "web,web_safari,mweb"
      : "mweb,web_safari,tv";
    const potBase = potProviderBaseUrl();
    args.push(
      "--extractor-args",
      `youtube:player_client=${clients}`,
      "--extractor-args",
      `youtubepot-bgutilhttp:base_url=${potBase}`,
    );
  }

  if (cookies) {
    args.push("--cookies", toToolPath(cookies));
  } else if (process.env.NODE_ENV === "production" && kind === "youtube") {
    console.warn(
      "[clipsey-media] no YOUTUBE_COOKIES — relying on PO tokens (+ optional MEDIA_PROXY)",
    );
  }
  return args;
}

/** Prefer forward slashes so Windows cmd.exe / yt-dlp don't choke on paths. */
function toToolPath(p: string) {
  return p.replace(/\\/g, "/");
}

function run(cmd: string, args: string[], signal?: AbortSignal) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    if (signal?.aborted) {
      resolve({ code: 130, stdout: "", stderr: "aborted" });
      return;
    }

    const child = spawn(cmd, args, {
      // Avoid shell:true — Windows path args get mangled ("path not found")
      windowsHide: true,
      env: process.env,
      // Don't pass signal to spawn — yt-dlp often ignores SIGTERM while stuck on
      // a CDN/socket; we escalate to SIGKILL ourselves below.
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (code: number, errText?: string) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr: errText ?? stderr });
    };

    const forceKill = () => {
      if (settled || child.killed) return;
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    };

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      // yt-dlp / nested ffmpeg can ignore SIGTERM when wedged — escalate.
      killTimer = setTimeout(forceKill, 2_000);
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    }

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.name === "AbortError" || signal?.aborted) {
        finish(130, stderr || "aborted");
        return;
      }
      if (err.code === "ENOENT") {
        finish(127, err.message);
        return;
      }
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      finish(signal?.aborted ? 130 : (code ?? 1));
    });
  });
}

async function resolveFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const direct = await run("ffmpeg", ["-version"]);
  if (direct.code === 0) return "ffmpeg";

  const candidates = [
    path.join(
      process.env.LOCALAPPDATA ?? "",
      "Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-9.1-full_build/bin/ffmpeg.exe",
    ),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // continue
    }
  }
  throw new Error("ffmpeg not found (install Gyan.FFmpeg or set FFMPEG_PATH)");
}

async function resolveYtdlp() {
  // Linux images usually ship `python3`; Windows often only has `python`.
  for (const bin of ["python3", "python"] as const) {
    const py = await run(bin, ["-m", "yt_dlp", "--version"]);
    if (py.code === 0) return { bin, prefix: ["-m", "yt_dlp"] as string[] };
  }

  const direct = await run("yt-dlp", ["--version"]);
  if (direct.code === 0) return { bin: "yt-dlp", prefix: [] as string[] };

  throw new Error("yt-dlp not found (pip install yt-dlp)");
}

export async function assertTools() {
  await resolveFfmpeg();
  await resolveYtdlp();
}

export type VideoEngagement = {
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  channelFollowerCount?: number;
};

export type ListedVideo = {
  id: string;
  url: string;
  title: string;
  durationSeconds?: number;
  postedAt?: string;
  engagement?: VideoEngagement;
};

export async function listYoutubeChannelVideos(
  handle: string,
  limit = 5,
  mode: "shorts" | "videos" = "shorts",
  signal?: AbortSignal,
): Promise<ListedVideo[]> {
  const clean = handle.replace(/^@/, "");
  const url =
    mode === "shorts"
      ? `https://www.youtube.com/@${clean}/shorts`
      : `https://www.youtube.com/@${clean}/videos`;
  const ytdlp = await resolveYtdlp();
  const ytArgs = await ytdlpSiteArgs(url);
  const result = await run(
    ytdlp.bin,
    [
      ...ytdlp.prefix,
      ...ytArgs,
      "--flat-playlist",
      "--dump-json",
      "--playlist-end",
      String(limit),
      url,
    ],
    signal,
  );

  if (result.code === 130 || signal?.aborted) {
    throw new Error("aborted");
  }

  if (result.code !== 0) {
    // Fall back to /videos if channel has no Shorts tab
    if (mode === "shorts") {
      return listYoutubeChannelVideos(handle, limit, "videos", signal);
    }
    throw new Error(`yt-dlp list failed for ${handle}: ${result.stderr || result.stdout}`);
  }

  const lines = result.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const videos: ListedVideo[] = [];
  for (const line of lines) {
    try {
      const row = JSON.parse(line) as {
        id?: string;
        url?: string;
        title?: string;
        duration?: number;
        timestamp?: number;
        webpage_url?: string;
        view_count?: number;
        like_count?: number;
        comment_count?: number;
        channel_follower_count?: number;
      };
      if (!row.id) continue;
      const engagement = pickEngagement(row);
      videos.push({
        id: row.id,
        url: row.webpage_url || row.url || `https://www.youtube.com/watch?v=${row.id}`,
        title: row.title ?? row.id,
        durationSeconds: typeof row.duration === "number" ? row.duration : undefined,
        postedAt:
          typeof row.timestamp === "number"
            ? new Date(row.timestamp * 1000).toISOString()
            : undefined,
        engagement: Object.keys(engagement).length ? engagement : undefined,
      });
    } catch {
      // ignore malformed lines
    }
  }
  return videos;
}

async function resolveGalleryDl() {
  for (const bin of ["gallery-dl", "python3", "python"] as const) {
    if (bin === "gallery-dl") {
      const direct = await run("gallery-dl", ["--version"]);
      if (direct.code === 0) return { bin: "gallery-dl", prefix: [] as string[] };
      continue;
    }
    const py = await run(bin, ["-m", "gallery_dl", "--version"]);
    if (py.code === 0) return { bin, prefix: ["-m", "gallery_dl"] as string[] };
  }
  throw new Error("gallery-dl not found (pip install gallery-dl) — required for X/Twitter scans");
}

/**
 * Twitter snowflake IDs exceed Number.MAX_SAFE_INTEGER. JSON.parse would round
 * them and point yt-dlp at the wrong tweet ("No video could be found").
 */
function parseJsonKeepingBigInts(text: string): unknown {
  const quoted = text.replace(
    /([{,]\s*)"(tweet_id|id|conversation_id|retweet_id)"\s*:\s*(\d{15,})\b/g,
    '$1"$2":"$3"',
  );
  return JSON.parse(quoted);
}

/**
 * List recent video posts from an X/Twitter account.
 * Uses gallery-dl (yt-dlp cannot playlist a profile media tab).
 */
function collectGalleryDlRows(raw: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];

  const pushNode = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      // gallery-dl often emits [url, metadata] or nested lists
      const meta = node.find((x) => x && typeof x === "object" && !Array.isArray(x));
      if (meta && typeof meta === "object") {
        rows.push(meta as Record<string, unknown>);
        return;
      }
      for (const child of node) pushNode(child);
      return;
    }
    if (typeof node === "object") rows.push(node as Record<string, unknown>);
  };

  const trimmed = raw.trim();
  if (!trimmed) return rows;

  // Prefer one-shot JSON (pretty-printed array/object). Fall back to NDJSON.
  try {
    pushNode(parseJsonKeepingBigInts(trimmed));
    return rows;
  } catch {
    // continue
  }

  for (const line of trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    try {
      pushNode(parseJsonKeepingBigInts(line));
    } catch {
      // ignore malformed lines
    }
  }
  return rows;
}

export async function listXAccountVideos(
  handle: string,
  limit = 5,
  signal?: AbortSignal,
): Promise<ListedVideo[]> {
  const clean = handle.replace(/^@/, "");
  const url = `https://x.com/${clean}/media`;
  const gdl = await resolveGalleryDl();
  const cookies = await resolveCookiesFile("x");
  if (!cookies) {
    throw new Error(
      `X list needs cookies — set X_COOKIES (Netscape jar with .x.com / .twitter.com). YOUTUBE_COOKIES alone is not enough.`,
    );
  }

  const args = [
    ...gdl.prefix,
    // Metadata only — worker downloads each status URL with yt-dlp later.
    "-j",
    "--range",
    `1-${Math.max(1, limit * 6)}`,
    "--cookies",
    toToolPath(cookies),
  ];
  const proxy = mediaProxyUrl();
  if (proxy) {
    args.push("--proxy", proxy);
  }
  args.push(url);

  const result = await run(gdl.bin, args, signal);
  if (result.code === 130 || signal?.aborted) throw new Error("aborted");

  const raw = `${result.stdout}\n${result.stderr}`.trim();
  if (/AuthRequired|authenticated cookies needed|login required/i.test(raw)) {
    throw new Error(
      `X auth required for @${clean} — X_COOKIES missing/expired (need auth_token + ct0 for .x.com).`,
    );
  }

  if (result.code !== 0) {
    throw new Error(
      `X list failed for @${clean}: ${result.stderr || result.stdout || "gallery-dl error"}`.slice(
        0,
        500,
      ),
    );
  }

  const rows = collectGalleryDlRows(result.stdout.trim());
  if (rows.some((row) => String(row.error ?? "") === "AuthRequired")) {
    throw new Error(
      `X auth required for @${clean} — X_COOKIES missing/expired (need auth_token + ct0 for .x.com).`,
    );
  }

  const videos: ListedVideo[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.error) continue;

    const ext = typeof row.extension === "string" ? row.extension.toLowerCase() : "";
    const type = typeof row.type === "string" ? row.type.toLowerCase() : "";
    const category = typeof row.category === "string" ? row.category.toLowerCase() : "";
    // Strict: photos/gifs must never become download jobs (yt-dlp → "No video found").
    if (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "webp" || ext === "gif") continue;
    const looksVideo =
      ext === "mp4" ||
      ext === "mov" ||
      ext === "m4v" ||
      type === "video" ||
      category === "video" ||
      (typeof row.filename === "string" && /\.(mp4|mov|m4v)(?:$|\?)/i.test(row.filename));
    if (!looksVideo) continue;

    // Prefer string IDs / URL digits — never trust a rounded Number snowflake.
    const fromUrl =
      (typeof row.tweet_url === "string" && row.tweet_url.match(/\/status\/(\d{15,})/)?.[1]) ||
      (typeof row.url === "string" && row.url.match(/\/status\/(\d{15,})/)?.[1]) ||
      (typeof row.filename === "string" && row.filename.match(/(\d{15,})/)?.[1]) ||
      null;
    const tweetId =
      (typeof row.tweet_id === "string" && /^\d{15,}$/.test(row.tweet_id) && row.tweet_id) ||
      (typeof row.id === "string" && /^\d{15,}$/.test(row.id) && row.id) ||
      fromUrl;
    if (!tweetId || seen.has(tweetId)) continue;

    const authorObj =
      (typeof row.author === "object" && row.author ? (row.author as Record<string, unknown>) : null) ||
      (typeof row.user === "object" && row.user ? (row.user as Record<string, unknown>) : null);
    const user =
      (authorObj && typeof authorObj.name === "string" && authorObj.name) ||
      (authorObj && typeof authorObj.nick === "string" && authorObj.nick) ||
      (typeof row.user === "string" && row.user) ||
      clean;
    const statusUrl =
      (typeof row.tweet_url === "string" && row.tweet_url) ||
      (typeof row.url === "string" && /\/status\//.test(row.url) && row.url) ||
      `https://x.com/${String(user).replace(/^@/, "")}/status/${tweetId}`;

    seen.add(tweetId);
    const description =
      (typeof row.description === "string" && row.description) ||
      (typeof row.content === "string" && row.content) ||
      (typeof row.tweet === "string" && row.tweet) ||
      `X clip ${tweetId}`;

    videos.push({
      id: tweetId,
      url: statusUrl,
      title: description.replace(/\s+/g, " ").trim().slice(0, 180) || `X clip ${tweetId}`,
      durationSeconds: typeof row.duration === "number" ? row.duration : undefined,
      postedAt:
        typeof row.date === "string"
          ? row.date
          : typeof row.timestamp === "number"
            ? new Date(row.timestamp * 1000).toISOString()
            : undefined,
      engagement: {
        viewCount: typeof row.view_count === "number" ? row.view_count : undefined,
        likeCount:
          typeof row.favorite_count === "number"
            ? row.favorite_count
            : typeof row.like_count === "number"
              ? row.like_count
              : undefined,
        commentCount:
          typeof row.reply_count === "number"
            ? row.reply_count
            : typeof row.comment_count === "number"
              ? row.comment_count
              : undefined,
      },
    });
    if (videos.length >= limit) break;
  }

  return videos;
}

export async function listPlatformVideos(
  platform: "youtube" | "x",
  handle: string,
  limit = 5,
  signal?: AbortSignal,
): Promise<ListedVideo[]> {
  if (platform === "x") return listXAccountVideos(handle, limit, signal);
  return listYoutubeChannelVideos(handle, limit, "shorts", signal);
}

function pickEngagement(row: {
  view_count?: number;
  like_count?: number;
  comment_count?: number;
  channel_follower_count?: number;
}): VideoEngagement {
  const engagement: VideoEngagement = {};
  if (typeof row.view_count === "number" && Number.isFinite(row.view_count)) {
    engagement.viewCount = row.view_count;
  }
  if (typeof row.like_count === "number" && Number.isFinite(row.like_count)) {
    engagement.likeCount = row.like_count;
  }
  if (typeof row.comment_count === "number" && Number.isFinite(row.comment_count)) {
    engagement.commentCount = row.comment_count;
  }
  if (
    typeof row.channel_follower_count === "number" &&
    Number.isFinite(row.channel_follower_count)
  ) {
    engagement.channelFollowerCount = row.channel_follower_count;
  }
  return engagement;
}

/** Probe duration before download — flat playlists often omit it. */
export async function probeYoutubeDuration(videoUrl: string): Promise<number | null> {
  const meta = await probeYoutubeMeta(videoUrl);
  return meta.durationSeconds;
}

/** Full metadata probe — duration + original post engagement. */
export async function probeYoutubeMeta(videoUrl: string): Promise<{
  durationSeconds: number | null;
  engagement: VideoEngagement;
  title?: string;
  postedAt?: string;
}> {
  const ytdlp = await resolveYtdlp();
  const ytArgs = await ytdlpSiteArgs(videoUrl);
  const result = await run(ytdlp.bin, [
    ...ytdlp.prefix,
    ...ytArgs,
    "--dump-json",
    "--no-playlist",
    "--skip-download",
    videoUrl,
  ]);
  if (result.code !== 0) {
    return { durationSeconds: null, engagement: {} };
  }

  try {
    const row = JSON.parse(result.stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "{}") as {
      duration?: number;
      title?: string;
      timestamp?: number;
      view_count?: number;
      like_count?: number;
      comment_count?: number;
      channel_follower_count?: number;
    };
    return {
      durationSeconds: typeof row.duration === "number" ? row.duration : null,
      engagement: pickEngagement(row),
      title: row.title,
      postedAt:
        typeof row.timestamp === "number"
          ? new Date(row.timestamp * 1000).toISOString()
          : undefined,
    };
  } catch {
    return { durationSeconds: null, engagement: {} };
  }
}

export async function downloadYoutubeVideo(
  videoUrl: string,
  outDir: string,
  basename: string,
  signal?: AbortSignal,
  options?: { maxDurationSeconds?: number },
) {
  await ensureDir(outDir);
  if (isXStatusUrl(videoUrl)) {
    return downloadXVideoWithAudio(videoUrl, outDir, basename, signal, options);
  }
  if (!isYoutubeUrl(videoUrl)) {
    return downloadGenericVideo(videoUrl, outDir, basename, signal, options);
  }

  const outTemplate = toToolPath(path.join(outDir, `${basename}.%(ext)s`));
  const ytdlp = await resolveYtdlp();
  const ytArgs = await ytdlpSiteArgs(videoUrl);
  const ffmpeg = await resolveFfmpeg();
  const ffmpegDir = path.dirname(ffmpeg);
  const format =
    "bv*[ext=mp4][height<=720]+ba[ext=m4a]/b[ext=mp4][height<=720]/b";
  const maxDuration =
    options?.maxDurationSeconds ??
    Number(process.env.MAX_CLIP_DURATION_SECONDS ?? 90);
  // Bail before pulling long VODs when flat-list duration was missing.
  // Do NOT use --download-sections: cutting at fetch time can chop the hook/payoff.
  const matchFilter =
    Number.isFinite(maxDuration) && maxDuration > 0
      ? `duration <= ${Math.floor(maxDuration)}`
      : null;

  const result = await run(
    ytdlp.bin,
    [
      ...ytdlp.prefix,
      ...ytArgs,
      "-f",
      format,
      ...(matchFilter ? ["--match-filter", matchFilter] : []),
      "--concurrent-fragments",
      "4",
      "--merge-output-format",
      "mp4",
      "--ffmpeg-location",
      toToolPath(ffmpegDir),
      "-o",
      outTemplate,
      "--no-playlist",
      "--no-mtime",
      "--no-progress",
      videoUrl,
    ],
    signal,
  );

  if (result.code === 130 || signal?.aborted) {
    throw new Error("aborted");
  }

  if (result.code !== 0) {
    throw new Error(`download failed: ${result.stderr || result.stdout}`);
  }

  return resolveDownloadOut(outDir, basename);
}

/** Twitch clips and other non-YouTube / non-X sources via yt-dlp. */
async function downloadGenericVideo(
  videoUrl: string,
  outDir: string,
  basename: string,
  signal?: AbortSignal,
  options?: { maxDurationSeconds?: number },
) {
  await ensureDir(outDir);
  const outTemplate = toToolPath(path.join(outDir, `${basename}.%(ext)s`));
  const ytdlp = await resolveYtdlp();
  const ytArgs = await ytdlpSiteArgs(videoUrl);
  const ffmpeg = await resolveFfmpeg();
  const ffmpegDir = path.dirname(ffmpeg);
  const maxDuration =
    options?.maxDurationSeconds ??
    Number(process.env.MAX_CLIP_DURATION_SECONDS ?? 90);
  const matchFilter =
    Number.isFinite(maxDuration) && maxDuration > 0
      ? `duration <= ${Math.floor(maxDuration)}`
      : null;

  const result = await run(
    ytdlp.bin,
    [
      ...ytdlp.prefix,
      ...ytArgs,
      "-f",
      "bv*[ext=mp4][height<=720]+ba[ext=m4a]/b[ext=mp4][height<=720]/b",
      ...(matchFilter ? ["--match-filter", matchFilter] : []),
      "--merge-output-format",
      "mp4",
      "--ffmpeg-location",
      toToolPath(ffmpegDir),
      "-o",
      outTemplate,
      "--no-playlist",
      "--no-mtime",
      "--no-progress",
      videoUrl,
    ],
    signal,
  );

  if (result.code === 130 || signal?.aborted) {
    throw new Error("aborted");
  }
  if (result.code !== 0) {
    throw new Error(`download failed: ${result.stderr || result.stdout}`);
  }
  return resolveDownloadOut(outDir, basename);
}

/**
 * X/Twitter: HLS is split video/audio. Progressive http is usually muxed A/V;
 * otherwise download video + audio separately and ffmpeg-mux ourselves.
 * Never fall back to video-only — that produced silent Approvals cards.
 */
async function downloadXVideoWithAudio(
  videoUrl: string,
  outDir: string,
  basename: string,
  signal?: AbortSignal,
  options?: { maxDurationSeconds?: number },
) {
  const ytdlp = await resolveYtdlp();
  const ytArgs = await ytdlpSiteArgs(videoUrl);
  const ffmpeg = await resolveFfmpeg();
  const ffmpegDir = path.dirname(ffmpeg);
  const maxDuration =
    options?.maxDurationSeconds ??
    Number(process.env.MAX_CLIP_DURATION_SECONDS ?? 90);
  const matchFilter =
    Number.isFinite(maxDuration) && maxDuration > 0
      ? `duration <= ${Math.floor(maxDuration)}`
      : null;

  const runYtdlp = async (
    formatExpr: string,
    outTemplate: string,
    extra: string[] = [],
  ) =>
    run(
      ytdlp.bin,
      [
        ...ytdlp.prefix,
        ...ytArgs,
        "-f",
        formatExpr,
        ...(matchFilter ? ["--match-filter", matchFilter] : []),
        "--concurrent-fragments",
        "4",
        "--ffmpeg-location",
        toToolPath(ffmpegDir),
        "-o",
        outTemplate,
        "--no-playlist",
        "--no-mtime",
        "--no-progress",
        ...extra,
        videoUrl,
      ],
      signal,
    );

  /** Remux/copy a video stream into a single mp4 (may be silent). */
  const asVideoOnlyMp4 = async (srcPath: string, reason: string) => {
    const merged = path.join(outDir, `${basename}.mp4`);
    if (path.resolve(srcPath) === path.resolve(merged) && /\.mp4$/i.test(srcPath)) {
      console.warn(`[clipsey-media] X video-only (${reason}) — ${videoUrl}`);
      return srcPath;
    }
    const remux = await run(
      ffmpeg,
      [
        "-y",
        "-i",
        toToolPath(srcPath),
        "-map",
        "0:v:0",
        "-an",
        "-c:v",
        "copy",
        "-movflags",
        "+faststart",
        toToolPath(merged),
      ],
      signal,
    );
    if (remux.code === 130 || signal?.aborted) throw new Error("aborted");
    if (remux.code !== 0) {
      // Last resort: return the source file even if remux failed.
      console.warn(
        `[clipsey-media] X video-only remux failed (${reason}); using source — ${videoUrl}`,
      );
      return srcPath;
    }
    console.warn(`[clipsey-media] X video-only (${reason}) — ${videoUrl}`);
    return merged;
  };

  // 1) Progressive Twitter MP4s (explicit IDs — height filters miss http-* rows).
  await wipeBasenameOutputs(outDir, basename);
  const progressiveTemplate = toToolPath(path.join(outDir, `${basename}.%(ext)s`));
  const progressive = await runYtdlp(
    "http-2176/http-832/http-256/http*",
    progressiveTemplate,
  );
  if (progressive.code === 130 || signal?.aborted) throw new Error("aborted");
  let progressivePath: string | null = null;
  if (progressive.code === 0) {
    progressivePath = await resolveDownloadOut(outDir, basename).catch(() => null);
    if (progressivePath && (await fileHasUsableAudio(progressivePath))) {
      console.log(`[clipsey-media] X audio ok via progressive http — ${videoUrl}`);
      return progressivePath;
    }
    console.warn(
      `[clipsey-media] X progressive missing usable audio — trying HLS video+audio mux`,
    );
  } else {
    console.warn(
      `[clipsey-media] X progressive unavailable — muxing HLS video+audio: ${(progressive.stderr || progressive.stdout).slice(0, 160)}`,
    );
  }

  // Keep progressive aside (name must NOT start with basename — wipe would delete it).
  let progressiveKeep: string | null = null;
  if (progressivePath) {
    progressiveKeep = path.join(outDir, `_keep_${basename}.mp4`);
    await copyFile(progressivePath, progressiveKeep);
  }

  // 2) Prefer mux with real audio — yt-dlp's bv+ba merge often leaves video-only on Railway.
  await wipeBasenameOutputs(outDir, basename);
  const videoTemplate = toToolPath(path.join(outDir, `${basename}.video.%(ext)s`));
  const audioTemplate = toToolPath(path.join(outDir, `${basename}.audio.%(ext)s`));

  const vRes = await runYtdlp("bv*[height<=720]/bv*/http*", videoTemplate);
  if (vRes.code === 130 || signal?.aborted) throw new Error("aborted");
  if (vRes.code !== 0) {
    if (progressiveKeep) {
      try {
        await access(progressiveKeep);
        return asVideoOnlyMp4(progressiveKeep, "progressive fallback after video fail");
      } catch {
        /* fall through */
      }
    }
    throw new Error(`X video download failed: ${vRes.stderr || vRes.stdout}`);
  }

  const videoPath = await resolveDownloadOut(outDir, `${basename}.video`);
  const aRes = await runYtdlp(
    "ba/bestaudio/hls-audio-128000-Audio/hls-audio-64000-Audio",
    audioTemplate,
  );
  if (aRes.code === 130 || signal?.aborted) throw new Error("aborted");
  if (aRes.code !== 0) {
    return asVideoOnlyMp4(
      videoPath,
      `no separate audio stream: ${(aRes.stderr || aRes.stdout).slice(0, 120)}`,
    );
  }

  const audioPath = await resolveDownloadOut(outDir, `${basename}.audio`);
  if (!(await fileHasUsableAudio(audioPath))) {
    return asVideoOnlyMp4(videoPath, "downloaded audio track empty/silent");
  }

  const merged = path.join(outDir, `${basename}.mp4`);
  const mux = await run(
    ffmpeg,
    [
      "-y",
      "-i",
      toToolPath(videoPath),
      "-i",
      toToolPath(audioPath),
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ar",
      "44100",
      "-ac",
      "2",
      "-shortest",
      "-movflags",
      "+faststart",
      toToolPath(merged),
    ],
    signal,
  );
  if (mux.code === 130 || signal?.aborted) throw new Error("aborted");
  if (mux.code !== 0) {
    return asVideoOnlyMp4(videoPath, `mux failed: ${(mux.stderr || mux.stdout).slice(0, 120)}`);
  }
  if (!(await fileHasUsableAudio(merged))) {
    // Silent mux is still a valid attachable clip.
    console.warn(`[clipsey-media] X mux silent but keeping video — ${videoUrl}`);
    return merged;
  }
  console.log(`[clipsey-media] X audio ok via ffmpeg mux — ${videoUrl}`);
  return merged;
}

async function resolveDownloadOut(outDir: string, basename: string) {
  const mp4 = path.join(outDir, `${basename}.mp4`);
  try {
    await access(mp4);
    return mp4;
  } catch {
    const files = await readdir(outDir);
    // Prefer merged mp4; avoid picking intermediate .video / .fhls fragment names first.
    const exact = files.find((f) => f === `${basename}.mp4`);
    const hit =
      exact ??
      files.find((f) => f.startsWith(`${basename}.`) && f.endsWith(".mp4")) ??
      files.find((f) => f.startsWith(basename));
    if (!hit) throw new Error(`download finished but missing file in ${outDir}`);
    return path.join(outDir, hit);
  }
}

async function wipeBasenameOutputs(outDir: string, basename: string) {
  try {
    const files = await readdir(outDir);
    await Promise.all(
      files
        .filter((f) => f === basename || f.startsWith(`${basename}.`))
        .map(async (f) => {
          try {
            await unlink(path.join(outDir, f));
          } catch {
            // ignore
          }
        }),
    );
  } catch {
    // dir may not exist yet
  }
}

function resolveFfprobeBin(ffmpeg: string) {
  return ffmpeg.toLowerCase().includes("ffmpeg")
    ? ffmpeg.replace(/ffmpeg(\.exe)?$/i, (_m, ext) => `ffprobe${ext ?? ""}`)
    : "ffprobe";
}

/** True when ffprobe sees at least one audio stream. */
async function fileHasAudioTrack(filePath: string): Promise<boolean> {
  const ffprobe = resolveFfprobeBin(await resolveFfmpeg());
  const probed = await run(
    ffprobe,
    [
      "-v",
      "error",
      "-select_streams",
      "a",
      "-show_entries",
      "stream=codec_type",
      "-of",
      "csv=p=0",
      toToolPath(filePath),
    ],
  );
  if (probed.code !== 0) return false;
  return /audio/i.test(probed.stdout);
}

/**
 * Twitter progressive MP4s often ship a silent AAC stub (~2kb/s, ~-91dB).
 * Presence of an audio stream is not enough — require real signal.
 */
async function fileHasUsableAudio(filePath: string): Promise<boolean> {
  if (!(await fileHasAudioTrack(filePath))) return false;

  const ffmpeg = await resolveFfmpeg();
  const ffprobe = resolveFfprobeBin(ffmpeg);
  const meta = await run(
    ffprobe,
    [
      "-v",
      "error",
      "-select_streams",
      "a:0",
      "-show_entries",
      "stream=bit_rate",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      toToolPath(filePath),
    ],
  );
  const bitRate = Number((meta.stdout || "").trim());
  // Real speech/music AAC is typically >= 48kb/s; silent stubs land ~1–8kb/s.
  if (Number.isFinite(bitRate) && bitRate > 0 && bitRate < 24_000) {
    console.warn(
      `[clipsey-media] audio stub detected (${bitRate} bps) — ${filePath}`,
    );
    return false;
  }

  // Confirm with a short volume probe (catches padded silent tracks with normal bitrate).
  const vol = await run(ffmpeg, [
    "-hide_banner",
    "-nostats",
    "-i",
    toToolPath(filePath),
    "-t",
    "8",
    "-af",
    "volumedetect",
    "-f",
    "null",
    "-",
  ]);
  const meanMatch = /mean_volume:\s*([-0-9.]+)\s*dB/i.exec(vol.stderr || "");
  const maxMatch = /max_volume:\s*([-0-9.]+)\s*dB/i.exec(vol.stderr || "");
  const mean = meanMatch ? Number(meanMatch[1]) : null;
  const max = maxMatch ? Number(maxMatch[1]) : null;
  if (mean != null && Number.isFinite(mean) && mean < -50) {
    console.warn(
      `[clipsey-media] silent audio (mean ${mean} dB, max ${max ?? "?"} dB) — ${filePath}`,
    );
    return false;
  }
  return true;
}

export async function repurposeClip(input: {
  rawPath: string;
  outDir: string;
  basename: string;
  identity: IdentityPack;
  signal?: AbortSignal;
}) {
  await ensureDir(input.outDir);
  const outPath = path.join(input.outDir, `${input.basename}.mp4`);
  const zoom = Math.max(1, Math.min(1.25, input.identity.cropZoom || 1.05));
  const trim = Math.max(0, input.identity.hookTrimSeconds || 0);

  // One-pass vertical crop; ultrafast is plenty for approvals / Shorts.
  const z = zoom > 1 ? zoom : 1;
  const vf =
    z > 1
      ? `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,scale=iw*${z}:ih*${z},crop=1080:1920`
      : `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920`;

  const args = ["-y", "-threads", "0"];
  if (trim > 0) args.push("-ss", String(trim));
  const hasAudio = await fileHasUsableAudio(input.rawPath);
  args.push("-i", toToolPath(input.rawPath), "-map", "0:v:0");
  if (hasAudio) {
    args.push("-map", "0:a:0");
  } else {
    throw new Error("cannot render — source file has no usable audio");
  }
  args.push(
    "-vf",
    vf,
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "26",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "44100",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    "-t",
    "59",
    toToolPath(outPath),
  );

  const ffmpeg = await resolveFfmpeg();
  const result = await run(ffmpeg, args, input.signal);
  if (result.code === 130 || input.signal?.aborted) {
    throw new Error("aborted");
  }
  if (result.code !== 0) {
    throw new Error(`ffmpeg failed: ${result.stderr || result.stdout}`);
  }
  if (!(await fileHasUsableAudio(outPath))) {
    throw new Error("ffmpeg finished but render has no usable audio");
  }
  return outPath;
}
