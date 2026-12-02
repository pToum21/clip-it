import { jobs, ownedAccounts, sourceAccounts } from "@clipsey/db";
import { JOB_STATES, type JobState } from "@clipsey/shared";
import { desc, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

function parseStates(raw: string | null): JobState[] | null {
  if (!raw?.trim()) return null;
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is JobState => (JOB_STATES as readonly string[]).includes(s));
  return parts.length ? parts : null;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const stateParam = url.searchParams.get("state");
    const states =
      parseStates(url.searchParams.get("states")) ??
      (stateParam && (JOB_STATES as readonly string[]).includes(stateParam)
        ? [stateParam as JobState]
        : null);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));

    const base = db()
      .select({
        job: jobs,
        owned: ownedAccounts,
        source: sourceAccounts,
      })
      .from(jobs)
      .leftJoin(ownedAccounts, eq(jobs.ownedAccountId, ownedAccounts.id))
      .leftJoin(sourceAccounts, eq(jobs.sourceAccountId, sourceAccounts.id));

    const rows = states
      ? await base.where(inArray(jobs.state, states)).orderBy(desc(jobs.updatedAt)).limit(limit)
      : await base.orderBy(desc(jobs.updatedAt)).limit(limit);

    return NextResponse.json({ jobs: rows });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
  }
}
