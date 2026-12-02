export declare function markWatchEvent(kind: string, message: string): Promise<void>;
export declare function isWatchStopRequested(startedAt: number): Promise<boolean>;
export declare function readWatchStatusFromDb(): Promise<{
    dbRunning: boolean;
    startedAt: number | null;
    stopRequested: boolean;
    result: null;
}>;
