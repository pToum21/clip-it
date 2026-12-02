import { type JobPayload } from "@clipsey/db";
export declare function recordOutcome(input: {
    ownedAccountId: string;
    jobId?: string;
    sourceAccountId?: string | null;
    action: "approve" | "reject" | "skip_long" | "published";
    label?: string;
    durationSeconds?: number | null;
    features?: Record<string, unknown>;
}): Promise<void>;
/** Source quality from past approvals vs rejects (Track B prior for ranking). */
export declare function sourceApproveRates(ownedAccountId?: string): Promise<Map<string, number>>;
export declare function scoreCandidate(input: {
    durationSeconds?: number | null;
    sourceApproveRate?: number;
    title?: string;
    nicheTags?: string[];
    engagement?: {
        viewCount?: number;
        likeCount?: number;
        commentCount?: number;
    };
}): number;
export declare function featuresFromJob(payload: JobPayload, sourceHandle?: string, nicheTags?: string[]): {
    title: string | undefined;
    durationSeconds: number | undefined;
    sourceHandle: string | undefined;
    nicheTags: string[];
    rankScore: number | undefined;
    engagement: import("@clipsey/db").SourceEngagement;
};
