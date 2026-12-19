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
  vector,
  index,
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
    /** X mentor observe mode — learn from watchlist mentors before any action queue. */
    xMentorMode: integer("x_mentor_mode").notNull().default(1),
    /** When mentor observation started (clock for day N/7). */
    observeStartedAt: timestamp("observe_started_at", { withTimezone: true }),
    observeUntil: timestamp("observe_until", { withTimezone: true }),
    /** Hard off in phase 1 — never queue likes/reposts/replies/posts until unlocked. */
    actionQueueEnabled: integer("action_queue_enabled").notNull().default(0),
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
/** Soft-cap mentors while in X mentor observe mode (phase 1). */
export const MENTOR_WATCHLIST_MAX = 10;

export type MentorEventKind = "post" | "reply" | "repost" | "quote" | "like_signal";

export type MentorEventMetrics = {
  likeCount?: number;
  replyCount?: number;
  repostCount?: number;
  quoteCount?: number;
  impressionCount?: number;
  bookmarkCount?: number;
};

export type MentorEventContext = {
  parentId?: string;
  parentAuthorId?: string;
  parentAuthorHandle?: string;
  parentText?: string;
  parentHasMedia?: boolean;
  parentMetrics?: MentorEventMetrics;
  parentAgeMinutes?: number;
  whyTag?: string;
  whyReason?: string;
};

export type MentorCadenceStats = {
  postsPerDay?: number;
  quotesPerDay?: number;
  repostsPerDay?: number;
  repliesPerDay?: number;
  peakHoursEt?: number[];
  mediaShare?: number;
  sampleDays?: number;
  eventCount?: number;
};

/** One persona refresh — so humans can see learning over time. */
export type MentorBriefUpdateLog = {
  at: string;
  eventCount: number;
  newEventsSincePrior?: number;
  summaryDelta?: string;
  addedToneNotes?: string[];
  addedTopics?: string[];
  addedOwnThreadNotes?: string[];
  addedAvoidNotes?: string[];
  tweakHints?: string[];
};

export type MentorBriefEvidence = {
  text: string;
  kind?: string;
  whyTag?: string;
  whyReason?: string;
  mentorHandle?: string;
};

export type MentorBriefJson = {
  /** Short headline for cards */
  summary?: string;
  /** Full inspectable persona writeup */
  longDescription?: string;
  cadence?: MentorCadenceStats;
  topWhyTags?: Array<{ tag: string; count: number }>;
  kindBreakdown?: Partial<Record<MentorEventKind, number>>;
  voiceTraits?: string[];
  topics?: string[];
  contentMixNotes?: string[];
  quoteStyleNotes?: string[];
  replyStyleNotes?: string[];
  avoidNotes?: string[];
  toneNotes?: string[];
  sampleHooks?: string[];
  ownThreadReplyNotes?: string[];
  /** Concrete training snippets grounding the persona */
  evidenceSnippets?: MentorBriefEvidence[];
  /** Actionable human review notes */
  tweakHints?: string[];
  /** Newest-first learning changelog */
  updateLog?: MentorBriefUpdateLog[];
  updatedAt?: string;
  /** Set when a human edits the brief in Knowledge — later observe folds prefer these fields. */
  humanEditedAt?: string;
};

/** Raw observed actions from mentor X accounts (phase-1 knowledge base). */
export const mentorEvents = pgTable(
  "mentor_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownedAccountId: uuid("owned_account_id")
      .notNull()
      .references(() => ownedAccounts.id, { onDelete: "cascade" }),
    mentorSourceId: uuid("mentor_source_id")
      .notNull()
      .references(() => sourceAccounts.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    kind: text("kind").$type<MentorEventKind>().notNull(),
    text: text("text"),
    hasMedia: integer("has_media").notNull().default(0),
    metricsJson: jsonb("metrics_json").$type<MentorEventMetrics>().notNull().default({}),
    contextJson: jsonb("context_json").$type<MentorEventContext>().notNull().default({}),
    /** OpenAI text-embedding-3-small (1536-d) for RAG retrieve. */
    embedding: vector("embedding", { dimensions: 1536 }),
    createdAtOnX: timestamp("created_at_on_x", { withTimezone: true }),
    ingestedAt: timestamp("ingested_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("mentor_events_owned_external_uidx").on(table.ownedAccountId, table.externalId),
    index("mentor_events_owned_ingested_idx").on(table.ownedAccountId, table.ingestedAt),
  ],
);

export type MentorActionKind = "post" | "reply" | "repost" | "quote";

export type MentorActionState =
  | "awaiting_approval"
  | "approved"
  | "rejected"
  | "needs_work"
  | "publishing"
  | "published"
  | "skipped"
  | "failed";

export type MentorActionContext = {
  targetUrl?: string;
  targetText?: string;
  targetAuthorHandle?: string;
  opportunityQuery?: string;
  peakHourHint?: number;
  /** KB event whose media should be downloaded + attached on publish */
  mediaEventId?: string;
  mediaExternalId?: string;
  mediaHandle?: string;
  needsMedia?: boolean;
  humanFeedback?: "approved" | "rejected" | "needs_work";
  feedbackNote?: string;
  feedbackGood?: string;
  feedbackGap?: string;
  /** Where the engagement target came from */
  source?: "home_timeline" | "kb" | "manual" | "streamscharts" | "twitch" | "kick";
  /** Direct media URL (Twitch or Kick clip) downloaded + attached on publish */
  mediaSourceUrl?: string;
  clipId?: string;
  clipTitle?: string;
  clipChannel?: string;
  clipViews?: number;
  clipDurationSeconds?: number;
  clipRank?: number;
  streamschartsUrl?: string;
  /** How the action was published. */
  publishVia?: "api" | "browser" | "manual_handoff";
  /** Short web fact-check caution for the source person or claim. */
  factCheck?: string;
};

/** KB-driven X action proposals — manual POST in testing, later autopilot. */
export const mentorActionProposals = pgTable(
  "mentor_action_proposals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownedAccountId: uuid("owned_account_id")
      .notNull()
      .references(() => ownedAccounts.id, { onDelete: "cascade" }),
    kind: text("kind").$type<MentorActionKind>().notNull(),
    draftText: text("draft_text"),
    targetExternalId: text("target_external_id"),
    rationale: text("rationale"),
    confidence: real("confidence").notNull().default(0.5),
    usedEventIds: jsonb("used_event_ids").$type<string[]>().notNull().default([]),
    contextJson: jsonb("context_json").$type<MentorActionContext>().notNull().default({}),
    state: text("state").$type<MentorActionState>().notNull().default("awaiting_approval"),
    publishedExternalId: text("published_external_id"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (table) => [
    index("mentor_action_proposals_owned_state_idx").on(table.ownedAccountId, table.state),
  ],
);

/** Rolling behavior brief per mentor or blended persona for an owned account. */
export const mentorBriefs = pgTable(
  "mentor_briefs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownedAccountId: uuid("owned_account_id")
      .notNull()
      .references(() => ownedAccounts.id, { onDelete: "cascade" }),
    /** null when briefKind = blended */
    mentorSourceId: uuid("mentor_source_id").references(() => sourceAccounts.id, {
      onDelete: "cascade",
    }),
    /** mentor = one source; blended = all mentors for this owned account */
    briefKind: text("brief_kind").notNull().default("mentor"),
    briefJson: jsonb("brief_json").$type<MentorBriefJson>().notNull().default({}),
    observeDays: real("observe_days").notNull().default(0),
    eventCount: integer("event_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("mentor_briefs_owned_kind_mentor_uidx").on(
      table.ownedAccountId,
      table.briefKind,
      table.mentorSourceId,
    ),
  ],
);
