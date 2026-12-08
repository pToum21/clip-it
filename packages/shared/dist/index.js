export const MAX_SOURCES_PER_OWNED = 20;
/** Phase-1 X mentor mode: soft-cap mentors per owned account. */
export const MENTOR_MAX_PER_OWNED = 8;
/** Observe window before action queue may be unlocked. */
export const MENTOR_OBSERVE_DAYS = 7;
/** Prefer Shorts / short-form only — skips long VODs like the MrBeast test pull. */
/** Training-friendly short-form ceiling (Shorts-ish; raise further if needed). */
export const MAX_CLIP_DURATION_SECONDS = 90;
export const YOUTUBE_LIST_MODE = "shorts"; // "shorts" | "videos"
export const PLATFORMS = ["tiktok", "instagram", "youtube", "x"];
/** Phase-1 product surface — X only. Other platforms remain in DB enum but gated in UI. */
export const ACTIVE_PLATFORMS = ["x"];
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
