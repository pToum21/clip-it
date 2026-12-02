import { isWatchStopRequested } from "./watch-control";
export type WatchRunResult = {
    discovered: number;
    createdJobs: number;
    skippedLong: number;
    cancelled?: boolean;
};
export declare function getWatchStatus(): Promise<{
    running: boolean;
    startedAt: number | null;
    result: WatchRunResult | null;
    error: string | null;
    stopRequested: boolean;
    ownedAccountId: string | undefined;
    limitPerSource: number | undefined;
}>;
export { isWatchStopRequested };
export declare function stopWatch(): Promise<{
    ok: boolean;
    stopped: true;
}>;
export declare function startWatch(options?: {
    ownedAccountId?: string;
    limitPerSource?: number;
    repoRoot?: string;
}): {
    ok: boolean;
    alreadyRunning: true;
    startedAt: number | null;
} | {
    ok: boolean;
    alreadyRunning: false;
    startedAt: number;
};
