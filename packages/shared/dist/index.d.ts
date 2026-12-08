export declare const MAX_SOURCES_PER_OWNED = 20;
/** Phase-1 X mentor mode: soft-cap mentors per owned account. */
export declare const MENTOR_MAX_PER_OWNED = 8;
/** Observe window before action queue may be unlocked. */
export declare const MENTOR_OBSERVE_DAYS = 7;
/** Prefer Shorts / short-form only — skips long VODs like the MrBeast test pull. */
/** Training-friendly short-form ceiling (Shorts-ish; raise further if needed). */
export declare const MAX_CLIP_DURATION_SECONDS = 90;
export declare const YOUTUBE_LIST_MODE: "shorts";
export declare const PLATFORMS: readonly ["tiktok", "instagram", "youtube", "x"];
export type Platform = (typeof PLATFORMS)[number];
/** Phase-1 product surface — X only. Other platforms remain in DB enum but gated in UI. */
export declare const ACTIVE_PLATFORMS: readonly ["x"];
export type ActivePlatform = (typeof ACTIVE_PLATFORMS)[number];
export declare const JOB_STATES: readonly ["detected", "ranked", "downloading", "editing", "awaiting_approval", "publishing", "published", "failed", "rejected"];
export type JobState = (typeof JOB_STATES)[number];
export type OwnedAccountStatus = "warming" | "active" | "restricted" | "paused";
/** Learned / curated brand memory for an owned account (Clipsey “self model”). */
export interface BrandBrief {
    audience?: string;
    doList?: string[];
    dontList?: string[];
    topics?: string[];
    ctaStyle?: string;
    bannedPhrases?: string[];
    /** Freeform notes from weekly reflection */
    summary?: string;
    updatedAt?: string;
}
export interface IdentityPack {
    displayName: string;
    bio?: string;
    captionVoice: string;
    captionColor: string;
    cropZoom: number;
    hookTrimSeconds: number;
    brandBrief?: BrandBrief;
}
export interface OwnedAccount {
    id: string;
    platform: Platform;
    handle: string;
    status: OwnedAccountStatus;
    identityPack: IdentityPack;
    dailyCap: number;
}
export interface SourceAccount {
    id: string;
    platform: Platform;
    handle: string;
    nicheTags: string[];
}
export interface WatchlistItem {
    ownedAccountId: string;
    sourceAccountId: string;
}
export interface PatternCard {
    id: string;
    hypothesis: string;
    confidence: number;
    scope: "owned" | "global";
    status: "active" | "retired";
    evidenceSourceIds: string[];
    evidenceOwnedIds: string[];
    track: "A" | "B" | "AB";
}
export interface AgentEvent {
    id: string;
    at: string;
    ownedAccountId?: string;
    kind: string;
    message: string;
}
