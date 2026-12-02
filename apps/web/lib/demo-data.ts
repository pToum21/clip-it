import type { AgentEvent, OwnedAccount, PatternCard, SourceAccount } from "@clipsey/shared";

export const demoOwnedAccounts: OwnedAccount[] = [
  {
    id: "own-tt",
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
    id: "own-ig",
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
    id: "own-yt",
    platform: "youtube",
    handle: "@clipseyclips",
    status: "active",
    dailyCap: 5,
    identityPack: {
      displayName: "CLIPSEY YT",
      captionVoice: "title-first shorts",
      captionColor: "#ffe600",
      cropZoom: 1.1,
      hookTrimSeconds: 0.5,
    },
  },
  {
    id: "own-x",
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

export const demoSources: SourceAccount[] = [
  { id: "src-1", platform: "youtube", handle: "@valorantfailhub", nicheTags: ["valorant", "fails"] },
  { id: "src-2", platform: "youtube", handle: "@streamerragecuts", nicheTags: ["rage", "variety"] },
  { id: "src-3", platform: "tiktok", handle: "@clutchstack", nicheTags: ["clutch", "fps"] },
];

export const demoEvents: AgentEvent[] = [
  {
    id: "ev-1",
    at: new Date().toISOString(),
    ownedAccountId: "own-yt",
    kind: "watch",
    message: "polled 3/20 sources — 2 new candidates",
  },
  {
    id: "ev-2",
    at: new Date().toISOString(),
    ownedAccountId: "own-yt",
    kind: "rank",
    message: "ranked candidate via Track A similarity + explore bonus",
  },
  {
    id: "ev-3",
    at: new Date().toISOString(),
    kind: "system",
    message: "worker online — queues not wired (scaffold)",
  },
];

export const demoPatterns: PatternCard[] = [
  {
    id: "pat-1",
    hypothesis: "15–25s clutch + question hook tends to lift follows",
    confidence: 0.42,
    scope: "global",
    status: "active",
    evidenceSourceIds: ["src-1"],
    evidenceOwnedIds: [],
    track: "A",
  },
  {
    id: "pat-2",
    hypothesis: "watermarked comedy skits underperform after rewrite",
    confidence: 0.31,
    scope: "owned",
    status: "active",
    evidenceSourceIds: ["src-2"],
    evidenceOwnedIds: [],
    track: "AB",
  },
];
