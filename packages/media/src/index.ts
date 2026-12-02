import { mkdir, access, readdir, writeFile } from "node:fs/promises";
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

let cookiesFilePromise: Promise<string | null> | null = null;

/**
 * Resolve Netscape cookies for yt-dlp.
 * Prefer YOUTUBE_COOKIES_FILE; otherwise materialize YOUTUBE_COOKIES env to disk.
 * Datacenter IPs usually need this or YouTube returns "Sign in to confirm you're not a bot".
 */
async function resolveYoutubeCookiesFile(): Promise<string | null> {
  const fromPath = process.env.YOUTUBE_COOKIES_FILE?.trim();
  if (fromPath) {
    try {
      await access(fromPath);
      return fromPath;
    } catch {
      console.warn(`[clipsey-media] YOUTUBE_COOKIES_FILE not readable: ${fromPath}`);
    }
  }

  const raw = process.env.YOUTUBE_COOKIES?.trim();
  if (!raw) return null;

  if (!cookiesFilePromise) {
    cookiesFilePromise = (async () => {
      const dir = path.join(mediaRoot(), ".secrets");
      await ensureDir(dir);
      const file = path.join(dir, "youtube-cookies.txt");
      // Railway secrets sometimes store literal \n; normalize to real newlines.
      const body = raw.includes("\n") ? raw : raw.replace(/\\n/g, "\n");
      await writeFile(file, body.endsWith("\n") ? body : `${body}\n`, "utf8");
      return file;
    })().catch((err) => {
      cookiesFilePromise = null;
      console.warn("[clipsey-media] failed to write YOUTUBE_COOKIES:", err);
      return null;
    });
  }
  return cookiesFilePromise;
}

/** Shared yt-dlp flags for YouTube (JS runtime + cookies + soft rate limit). */
async function ytdlpYoutubeArgs(): Promise<string[]> {
  const args: string[] = [
    // Deno is default when on PATH; also enable Node (worker image always has it).
    "--js-runtimes",
    "deno",
    "--js-runtimes",
    "node",
    "--sleep-requests",
    "1",
    "--extractor-args",
    "youtube:player_client=web,mweb,android",
  ];

  const cookies = await resolveYoutubeCookiesFile();
  if (cookies) {
    args.push("--cookies", toToolPath(cookies));
  } else if (process.env.NODE_ENV === "production") {
    console.warn(
      "[clipsey-media] no YOUTUBE_COOKIES / YOUTUBE_COOKIES_FILE — YouTube may block datacenter IPs",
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
      signal,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.name === "AbortError" || signal?.aborted) {
        resolve({ code: 130, stdout, stderr: stderr || "aborted" });
        return;
      }
      if (err.code === "ENOENT") {
        resolve({ code: 127, stdout, stderr: err.message });
        return;
      }
      reject(err);
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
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
  const ytArgs = await ytdlpYoutubeArgs();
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
  const ytArgs = await ytdlpYoutubeArgs();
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
) {
  await ensureDir(outDir);
  const outTemplate = toToolPath(path.join(outDir, `${basename}.%(ext)s`));
  const ytdlp = await resolveYtdlp();
  const ytArgs = await ytdlpYoutubeArgs();
  const ffmpeg = await resolveFfmpeg();
  const ffmpegDir = path.dirname(ffmpeg);

  const result = await run(
    ytdlp.bin,
    [
      ...ytdlp.prefix,
      ...ytArgs,
      "-f",
      "bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4]/b",
      "--merge-output-format",
      "mp4",
      "--ffmpeg-location",
      toToolPath(ffmpegDir),
      "-o",
      outTemplate,
      "--no-playlist",
      "--no-mtime",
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

  const mp4 = path.join(outDir, `${basename}.mp4`);
  try {
    await access(mp4);
    return mp4;
  } catch {
    const files = await readdir(outDir);
    const hit = files.find((f) => f.startsWith(basename));
    if (!hit) throw new Error(`download finished but missing file in ${outDir}`);
    return path.join(outDir, hit);
  }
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

  const vf = [`scale=-2:1920`, `crop=1080:1920`];
  if (zoom > 1) {
    vf.push(`scale=iw*${zoom}:ih*${zoom}`, `crop=1080:1920`);
  }

  const args = ["-y"];
  if (trim > 0) args.push("-ss", String(trim));
  args.push(
    "-i",
    toToolPath(input.rawPath),
    "-vf",
    vf.join(","),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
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
  return outPath;
}
