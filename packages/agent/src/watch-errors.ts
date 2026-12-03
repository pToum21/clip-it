/** Turn raw yt-dlp / gallery-dl / network noise into short operator-facing watch errors. */

export function humanizeWatchError(handle: string, raw: string): string {
  const text = raw.toLowerCase();
  const tag = handle.startsWith("@") ? handle : `@${handle}`;

  if (text.includes("gallery-dl not found")) {
    return `Worker missing gallery-dl while listing ${tag} (needed for X scans). Redeploy the worker image.`;
  }

  if (
    text.includes("404") ||
    text.includes("requested entity was not found") ||
    text.includes("unable to download webpage") ||
    text.includes("unable to download api page") ||
    text.includes("not found")
  ) {
    return `${tag} not found (dead or wrong handle). Remove it on /WATCHLIST or replace with the correct @handle.`;
  }

  if (
    text.includes("private") ||
    text.includes("members-only") ||
    text.includes("sign in to confirm") ||
    text.includes("login required") ||
    text.includes("authorization") ||
    text.includes("cookies")
  ) {
    return `${tag} is private/restricted — set YOUTUBE_COOKIES or X_COOKIES on the worker if this keeps failing.`;
  }

  if (text.includes("timed out") || text.includes("timeout")) {
    return `${tag} timed out while listing clips. Try /RUN WATCH again.`;
  }

  if (text.includes("yt-dlp not found") || text.includes("ffmpeg not found")) {
    return `Local tools missing while listing ${tag}. Install yt-dlp + ffmpeg (+ gallery-dl for X), then retry.`;
  }

  // Strip yt-dlp deprecation / retry spam; keep a short tail
  const cleaned = raw
    .replace(/Deprecated Feature:[\s\S]*?(?=WARNING:|ERROR:|$)/gi, "")
    .replace(/WARNING:\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const short = cleaned.length > 180 ? `${cleaned.slice(0, 177)}…` : cleaned;
  return `Failed listing ${tag}: ${short || "unknown error"}`;
}
