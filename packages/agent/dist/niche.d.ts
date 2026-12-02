/** Lightweight niche review from handle + recent titles (no LLM key required). */
/**
 * Infer niche tags from a source handle + recent post titles.
 * Creator tags only stick when the channel is about that person — not a one-off title mention.
 */
export declare function inferNicheTags(input: {
    handle?: string;
    titles?: string[];
    platform?: string;
    maxTags?: number;
}): string[];
export declare function mergeNicheTags(manual: string[], inferred: string[], maxTags?: number): string[];
