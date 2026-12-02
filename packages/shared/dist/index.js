export const MAX_SOURCES_PER_OWNED = 20;
/** Prefer Shorts / short-form only — skips long VODs like the MrBeast test pull. */
/** Training-friendly short-form ceiling (Shorts-ish; raise further if needed). */
export const MAX_CLIP_DURATION_SECONDS = 90;
export const YOUTUBE_LIST_MODE = "shorts"; // "shorts" | "videos"
export const PLATFORMS = ["tiktok", "instagram", "youtube", "x"];
export const JOB_STATES = [
    "detected",
    "ranked",
    "downloading",
    "editing",
    "awaiting_approval",
    "publishing",
    "published",
    "failed",
    "rejected",
];
