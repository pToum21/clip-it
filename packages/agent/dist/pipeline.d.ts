export declare function runWatchCycle(options?: {
    ownedAccountId?: string;
    limitPerSource?: number;
    repoRoot?: string;
    signal?: AbortSignal;
    runStartedAt?: number;
}): Promise<{
    discovered: number;
    createdJobs: number;
    skippedLong: number;
    cancelled: boolean;
}>;
export declare function processPendingJobs(limit?: number, repoRoot?: string, signal?: AbortSignal): Promise<number>;
