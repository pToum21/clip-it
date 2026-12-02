export type TrainingIntel = {
    decisions: {
        approve: number;
        reject: number;
        skipLong: number;
        published: number;
        totalTaste: number;
        approveRate: number | null;
    };
    sources: Array<{
        sourceAccountId: string;
        handle: string;
        platform: string;
        approve: number;
        reject: number;
        total: number;
        approveRate: number;
    }>;
    niches: Array<{
        tag: string;
        approve: number;
        reject: number;
        total: number;
        approveRate: number;
    }>;
    durations: Array<{
        bucket: string;
        approve: number;
        reject: number;
        total: number;
        approveRate: number;
    }>;
    insights: Array<{
        kind: "source" | "niche" | "duration" | "summary";
        headline: string;
        detail: string;
        confidence: number;
    }>;
    queue: {
        awaitingApproval: number;
    };
};
/** Aggregate approve/reject taste into operator-useful intel (no LLM). */
export declare function computeTrainingIntel(ownedAccountId?: string): Promise<TrainingIntel>;
