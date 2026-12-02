import type { IdentityPack } from "@clipsey/shared";
export * from "./storage";
export declare function mediaRoot(cwd?: string): string;
export declare function assertTools(): Promise<void>;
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
export declare function listYoutubeChannelVideos(handle: string, limit?: number, mode?: "shorts" | "videos", signal?: AbortSignal): Promise<ListedVideo[]>;
/** Probe duration before download — flat playlists often omit it. */
export declare function probeYoutubeDuration(videoUrl: string): Promise<number | null>;
/** Full metadata probe — duration + original post engagement. */
export declare function probeYoutubeMeta(videoUrl: string): Promise<{
    durationSeconds: number | null;
    engagement: VideoEngagement;
    title?: string;
    postedAt?: string;
}>;
export declare function downloadYoutubeVideo(videoUrl: string, outDir: string, basename: string, signal?: AbortSignal): Promise<string>;
export declare function repurposeClip(input: {
    rawPath: string;
    outDir: string;
    basename: string;
    identity: IdentityPack;
    signal?: AbortSignal;
}): Promise<string>;
