import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { createDb } from "./client";
import { agentEvents, ownedAccounts, patternCards, sourceAccounts } from "./schema";
const SEED_OWNED = [
    {
        platform: "tiktok",
        handle: "@clipsey.tt",
        status: "warming",
        dailyCap: 6,
        identityPack: {
            displayName: "CLIPSEY TT",
            captionVoice: "short punchy hooks",
            captionColor: "#f2f0ea",
            cropZoom: 1.08,
            hookTrimSeconds: 0.4,
        },
    },
    {
        platform: "instagram",
        handle: "@clipsey.ig",
        status: "warming",
        dailyCap: 4,
        identityPack: {
            displayName: "CLIPSEY IG",
            captionVoice: "clean reel captions",
            captionColor: "#ffffff",
            cropZoom: 1.05,
            hookTrimSeconds: 0.3,
        },
    },
    {
        platform: "youtube",
        handle: "@clipseyclips",
        status: "active",
        dailyCap: 20,
        identityPack: {
            displayName: "CLIPSEY YT",
            captionVoice: "title-first shorts",
            captionColor: "#ffe600",
            cropZoom: 1.1,
            hookTrimSeconds: 0.5,
        },
    },
    {
        platform: "x",
        handle: "@clipsey_x",
        status: "warming",
        dailyCap: 8,
        identityPack: {
            displayName: "CLIPSEY X",
            captionVoice: "bare text + clip",
            captionColor: "#f2f0ea",
            cropZoom: 1.02,
            hookTrimSeconds: 0.2,
        },
    },
];
/** Junk / demo / test handles to purge — add your real channels in the dashboard. */
const JUNK_HANDLES = [
    "@valorantfailhub",
    "@streamerragecuts",
    "@clutchstack",
    "@MrBeastGaming",
];
async function main() {
    const db = createDb();
    for (const row of SEED_OWNED) {
        const existing = await db
            .select()
            .from(ownedAccounts)
            .where(eq(ownedAccounts.platform, row.platform))
            .limit(1);
        if (existing.length === 0) {
            await db.insert(ownedAccounts).values(row);
        }
    }
    // Remove junk catalog sources (cascades watchlist/posts)
    await db.delete(sourceAccounts).where(inArray(sourceAccounts.handle, JUNK_HANDLES));
    const patterns = await db.select().from(patternCards).limit(1);
    if (patterns.length === 0) {
        await db.insert(patternCards).values([
            {
                hypothesis: "Shorts ≤60s with strong first-3s hooks win more approvals",
                confidence: 0.4,
                scope: "global",
                status: "active",
                track: "A",
                evidenceSourceIds: [],
                evidenceOwnedIds: [],
            },
            {
                hypothesis: "Long-form VODs should be skipped — low clip yield / heavy download",
                confidence: 0.55,
                scope: "global",
                status: "active",
                track: "AB",
                evidenceSourceIds: [],
                evidenceOwnedIds: [],
            },
        ]);
    }
    await db.insert(agentEvents).values({
        kind: "system",
        message: "seed refreshed — junk sources cleared; add real clip channels on /WATCHLIST",
    });
    console.log("[clipsey-db] seed complete (junk sources purged)");
    process.exit(0);
}
main().catch((err) => {
    console.error(err);
    process.exit(1);
});
