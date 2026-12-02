/** Turn raw yt-dlp / network noise into short operator-facing watch errors. */
export function humanizeWatchError(handle, raw) {
    const text = raw.toLowerCase();
    const tag = handle.startsWith("@") ? handle : `@${handle}`;
    if (text.includes("404") ||
        text.includes("requested entity was not found") ||
        text.includes("unable to download webpage") ||
        text.includes("unable to download api page")) {
        return `${tag} not found on YouTube (dead or wrong handle). Remove it on /WATCHLIST or replace with the correct @handle.`;
    }
    if (text.includes("private") || text.includes("members-only") || text.includes("sign in to confirm")) {
        return `${tag} is private or restricted — Clipsey can't list its Shorts.`;
    }
    if (text.includes("timed out") || text.includes("timeout")) {
        return `${tag} timed out while listing Shorts. Try /RUN WATCH again.`;
    }
    if (text.includes("yt-dlp not found") || text.includes("ffmpeg not found")) {
        return `Local tools missing while listing ${tag}. Install yt-dlp + ffmpeg, then retry.`;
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
