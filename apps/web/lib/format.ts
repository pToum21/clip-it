export function formatCount(n?: number | null) {
  if (n == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}K`;
  return String(Math.round(n));
}

export function engagementLines(engagement?: {
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  channelFollowerCount?: number;
} | null) {
  if (!engagement) return null;
  const parts = [
    engagement.viewCount != null ? `${formatCount(engagement.viewCount)} views` : null,
    engagement.likeCount != null ? `${formatCount(engagement.likeCount)} likes` : null,
    engagement.commentCount != null ? `${formatCount(engagement.commentCount)} comments` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function engagementLabel(engagement?: {
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  channelFollowerCount?: number;
  fetchedAt?: string;
} | null) {
  const line = engagementLines(engagement);
  if (line) return `/ORIGINAL · ${line}`;
  if (engagement?.fetchedAt) return "/ORIGINAL · engagement unavailable from YouTube";
  return "/ORIGINAL · engagement not fetched yet — re-run watch for new jobs";
}
