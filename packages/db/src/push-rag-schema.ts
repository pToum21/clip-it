import "dotenv/config";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const sql = postgres(url, { max: 1 });

await sql`CREATE EXTENSION IF NOT EXISTS vector`;

await sql`
  ALTER TABLE mentor_events
  ADD COLUMN IF NOT EXISTS embedding vector(1536)
`;

await sql`
  CREATE TABLE IF NOT EXISTS mentor_action_proposals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owned_account_id uuid NOT NULL REFERENCES owned_accounts(id) ON DELETE CASCADE,
    kind text NOT NULL,
    draft_text text,
    target_external_id text,
    rationale text,
    confidence real NOT NULL DEFAULT 0.5,
    used_event_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
    context_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    state text NOT NULL DEFAULT 'awaiting_approval',
    published_external_id text,
    error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    published_at timestamptz
  )
`;

await sql`
  CREATE INDEX IF NOT EXISTS mentor_events_owned_ingested_idx
  ON mentor_events (owned_account_id, ingested_at)
`;

await sql`
  CREATE INDEX IF NOT EXISTS mentor_action_proposals_owned_state_idx
  ON mentor_action_proposals (owned_account_id, state)
`;

console.log("RAG schema applied");
await sql.end({ timeout: 5 });
