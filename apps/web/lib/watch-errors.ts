/** Operator-facing watch errors for Live UI (mirrors @clipsey/agent helper). */

export function humanizeWatchError(handle: string, raw: string): string {
  const text = raw.toLowerCase();
  const tag = handle.startsWith("@") ? handle : `@${handle}`;

  if (
    text.includes("404") ||
    text.includes("requested entity was not found") ||
    text.includes("unable to download webpage") ||
    text.includes("unable to download api page")
  ) {
    return `${tag} not found on YouTube (dead or wrong handle). Remove it on /WATCHLIST or replace with the correct @handle.`;
  }

  if (text.includes("private") || text.includes("members-only") || text.includes("sign in to confirm")) {
    return `${tag} is private or restricted — Clipsey can't list its Shorts.`;
  }

  if (text.includes("timed out") || text.includes("timeout")) {
    return `${tag} timed out while listing Shorts. Try /RUN WATCH again.`;
  }

  const cleaned = raw
    .replace(/Deprecated Feature:[\s\S]*?(?=WARNING:|ERROR:|$)/gi, "")
    .replace(/WARNING:\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const short = cleaned.length > 180 ? `${cleaned.slice(0, 177)}…` : cleaned;
  return `Failed listing ${tag}: ${short || "unknown error"}`;
}

export function formatEventMessage(kind: string, message: string) {
  if (kind !== "watch_error") return message;
  if (message.includes("not found on YouTube") || message.includes("dead or wrong handle")) {
    return message;
  }
  const handleMatch = message.match(/@[\w.-]+/);
  const handle = handleMatch?.[0] ?? "source";
  const raw = message.replace(/^failed listing [^:]+:\s*/i, "");
  return humanizeWatchError(handle, raw);
}
