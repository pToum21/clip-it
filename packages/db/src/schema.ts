import { sql } from "drizzle-orm";
import {
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { IdentityPack } from "@clipsey/shared";

export const platformEnum = pgEnum("platform", [
  "tiktok",
  "instagram",
  "youtube",
  "x",
]);

export const ownedStatusEnum = pgEnum("owned_status", [
  "warming",
  "active",
  "restricted",
  "paused",
]);

export const jobStateEnum = pgEnum("job_state", [
  "detected",
  "ranked",
  "downloading",
  "editing",
  "awaiting_approval",
  "publishing",
  "published",
  "failed",
  "rejected",
]);

export const patternScopeEnum = pgEnum("pattern_scope", ["owned", "global"]);
export const patternStatusEnum = pgEnum("pattern_status", ["active", "retired"]);
export const patternTrackEnum = pgEnum("pattern_track", ["A", "B", "AB"]);

export type OAuthTokens = {
  accessToken: string;
  refreshToken?: string;
  expiryDate?: number;
  scope?: string;
  tokenType?: string;
};

export const ownedAccounts = pgTable(
  "owned_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    platform: platformEnum("platform").notNull(),
    handle: text("handle").notNull(),
    status: ownedStatusEnum("status").notNull().default("warming"),
    identityPack: jsonb("identity_pack").$type<IdentityPack>().notNull(),
    dailyCap: integer("daily_cap").notNull().default(5),
    /** Kill switch + confidence gate for suggest/auto-post. */
    autopilotEnabled: integer("autopilot_enabled").notNull().default(0),
    autopilotMinConfidence: real("autopilot_min_confidence").notNull().default(0.75),
    externalChannelId: text("external_channel_id"),
    oauthTokens: jsonb("oauth_tokens").$type<OAuthTokens | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("owned_accounts_platform_handle_uidx").on(table.platform, table.handle)],
);

export type SourceScorecard = {
  sampleSize?: number;
  medianViews?: number;
  medianLikes?: number;
  likeRate?: number;
  bestDurationBucket?: string;
  topTitleCues?: string[];
  postFrequencyPerWeek?: number;
  updatedAt?: string;
};

export const sourceAccounts = pgTable(
  "source_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    platform: platformEnum("platform").notNull(),
    handle: text("handle").notNull(),
    nicheTags: text("niche_tags").array().notNull().default(sql`ARRAY[]::text[]`),
    researchJson: jsonb("research_json").$type<
      (Record<string, unknown> & { scorecard?: SourceScorecard }) | null
    >(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("source_accounts_platform_handle_uidx").on(table.platform, table.handle)],
);

export const watchlistItems = pgTable(
  "watchlist_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownedAccountId: uuid("owned_account_id")
      .notNull()
      .references(() => ownedAccounts.id, { onDelete: "cascade" }),
    sourceAccountId: uuid("source_account_id")
      .notNull()
      .references(() => sourceAccounts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("watchlist_owned_source_uidx").on(table.ownedAccountId, table.sourceAccountId),
  ],
);

export const sourcePosts = pgTable(
  "source_posts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sourceAccountId: uuid("source_account_id")
      .notNull()
      .references(() => sourceAccounts.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    url: text("url").notNull(),
    title: text("title"),
    caption: text("caption"),
    durationSeconds: real("duration_seconds"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    statsJson: jsonb("stats_json").$type<Record<string, unknown>>().default({}),
    discoveredAt: timestamp("discovered_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("source_posts_source_external_uidx").on(table.sourceAccountId, table.externalId),
  ],
);

export type SourceEngagement = {
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  channelFollowerCount?: number;
  fetchedAt?: string;
};

export type JobPayload = {
  sourcePostId?: string;
  sourceUrl?: string;
  title?: string;
  caption?: string;
  /** Short on-screen hook from LLM (first ~3s) */
  hook?: string;
  rawPath?: string;
  renderPath?: string;
  /** Object storage key when S3/R2 is configured */
  renderKey?: string;
  previewUrl?: string;
  durationSeconds?: number;
  rankScore?: number;
  publishedExternalId?: string;
  /** Last cleared external id after unlock_repost (deleted on platform). */
  priorPublishedExternalId?: string;
  publishError?: string;
  /** Original source-post engagement at discovery time */
  engagement?: SourceEngagement;
  /** Owned-account post performance pulled back from X / YouTube */
  ownedPerformance?: {
    viewCount?: number;
    likeCount?: number;
    commentCount?: number;
    replyCount?: number;
    repostCount?: number;
    quoteCount?: number;
    impressionCount?: number;
    bookmarkCount?: number;
    fetchedAt?: string;
    /** Compact time series for the knowledge base (newest last). */
    history?: Array<{
      fetchedAt: string;
      viewCount?: number;
      likeCount?: number;
      commentCount?: number;
      replyCount?: number;
      repostCount?: number;
      impressionCount?: number;
    }>;
  };
  llm?: {
    model?: string;
    captionGenerated?: boolean;
    captionEdited?: boolean;
    /** 1–2 sentence explanation shown in UI */
    reason?: string;
  };
  /** Human-readable why this clip was ranked into Approvals */
  rankWhy?: string;
  /** Optional reject tag for learning */
  rejectReason?: string;
  publishedAt?: string;
  /** Derived from owned performance thresholds */
  outcomeLabel?: "winner" | "meh" | "dud";
  /** Autopilot suggestion metadata */
  suggestPost?: {
    confidence: number;
    reason: string;
    at: string;
  };
  edit?: {
    cropZoom?: number;
    hookTrimSeconds?: number;
    captionColor?: string;
  };
};

export type DecisionCaseRow = {
  sourceHandle?: string;
  sourcePlatform?: string;
  nicheTags?: string[];
  title?: string;
  durationSeconds?: number | null;
  sourceViews?: number;
  sourceLikes?: number;
  relativeHeat?: number;
  decision?: "approve" | "reject" | "published" | "skip_long";
  rejectReason?: string;
  caption?: string;
  hook?: string;
  captionReason?: string;
  captionEdited?: boolean;
  platform?: string;
  publishedExternalId?: string;
  publishedAt?: string;
  outcomeLabel?: "winner" | "meh" | "dud";
  ownedViews?: number;
  ownedLikes?: number;
  rankScore?: number;
  rankWhy?: string;
};

export const jobs = pgTable("jobs", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownedAccountId: uuid("owned_account_id")
    .notNull()
    .references(() => ownedAccounts.id, { onDelete: "cascade" }),
  sourceAccountId: uuid("source_account_id").references(() => sourceAccounts.id, {
    onDelete: "set null",
  }),
  sourcePostId: uuid("source_post_id").references(() => sourcePosts.id, {
    onDelete: "set null",
  }),
  state: jobStateEnum("state").notNull().default("detected"),
  payload: jsonb("payload").$type<JobPayload>().notNull().default({}),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const learningOutcomes = pgTable("learning_outcomes", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownedAccountId: uuid("owned_account_id")
    .notNull()
    .references(() => ownedAccounts.id, { onDelete: "cascade" }),
  jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
  sourceAccountId: uuid("source_account_id").references(() => sourceAccounts.id, {
    onDelete: "set null",
  }),
  action: text("action").notNull(), // approve | reject | skip_long | published
  label: text("label"),
  durationSeconds: real("duration_seconds"),
  featuresJson: jsonb("features_json").$type<Record<string, unknown>>().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const patternCards = pgTable("pattern_cards", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownedAccountId: uuid("owned_account_id").references(() => ownedAccounts.id, {
    onDelete: "cascade",
  }),
  hypothesis: text("hypothesis").notNull(),
  confidence: real("confidence").notNull().default(0.3),
  scope: patternScopeEnum("scope").notNull().default("global"),
  status: patternStatusEnum("status").notNull().default("active"),
  track: patternTrackEnum("track").notNull().default("A"),
  evidenceSourceIds: text("evidence_source_ids").array().notNull().default(sql`ARRAY[]::text[]`),
  evidenceOwnedIds: text("evidence_owned_ids").array().notNull().default(sql`ARRAY[]::text[]`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agentEvents = pgTable("agent_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownedAccountId: uuid("owned_account_id").references(() => ownedAccounts.id, {
    onDelete: "set null",
  }),
  kind: text("kind").notNull(),
  message: text("message").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Closed-loop knowledge base row — one evolving case per job. */
export const decisionCases = pgTable(
  "decision_cases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    ownedAccountId: uuid("owned_account_id")
      .notNull()
      .references(() => ownedAccounts.id, { onDelete: "cascade" }),
    sourceAccountId: uuid("source_account_id").references(() => sourceAccounts.id, {
      onDelete: "set null",
    }),
    caseJson: jsonb("case_json").$type<DecisionCaseRow>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("decision_cases_job_uidx").on(table.jobId)],
);

export const WATCHLIST_MAX = 20;
