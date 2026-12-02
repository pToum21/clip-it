import { and, desc, eq, gte, or } from "drizzle-orm";
import { agentEvents, getDb } from "@clipsey/db";

export async function markWatchEvent(kind: string, message: string) {
  try {
    await getDb().insert(agentEvents).values({ kind, message });
  } catch (err) {
    console.warn("[watch-control] failed to mark event", kind, err);
  }
}

export async function isWatchStopRequested(startedAt: number) {
  const db = getDb();
  const [row] = await db
    .select()
    .from(agentEvents)
    .where(
      and(
        eq(agentEvents.kind, "watch_run_stop"),
        gte(agentEvents.createdAt, new Date(startedAt - 1000)),
      ),
    )
    .orderBy(desc(agentEvents.createdAt))
    .limit(1);
  return Boolean(row);
}

export async function readWatchStatusFromDb() {
  const db = getDb();

  const rows = await db
    .select()
    .from(agentEvents)
    .where(
      or(
        eq(agentEvents.kind, "watch_run_start"),
        eq(agentEvents.kind, "watch_run_end"),
        eq(agentEvents.kind, "watch_run_stop"),
      ),
    )
    .orderBy(desc(agentEvents.createdAt))
    .limit(30);

  let startedAt: number | null = null;
  let dbRunning = false;
  let stopRequested = false;
  let result: {
    discovered: number;
    createdJobs: number;
    skippedLong: number;
    cancelled?: boolean;
  } | null = null;

  for (const row of rows) {
    if (row.kind !== "watch_run_start") continue;
    const ts = Number(row.message) || new Date(row.createdAt).getTime();
    startedAt = ts;
    const endedAfter = rows.some(
      (r) =>
        r.kind === "watch_run_end" &&
        new Date(r.createdAt).getTime() >= new Date(row.createdAt).getTime(),
    );
    dbRunning = !endedAfter;
    stopRequested = rows.some(
      (r) =>
        r.kind === "watch_run_stop" &&
        new Date(r.createdAt).getTime() >= new Date(row.createdAt).getTime() &&
        !endedAfter,
    );
    const end = rows.find(
      (r) =>
        r.kind === "watch_run_end" &&
        new Date(r.createdAt).getTime() >= new Date(row.createdAt).getTime(),
    );
    if (end) {
      try {
        result = JSON.parse(end.message) as typeof result;
      } catch {
        // ignore
      }
    }
    break;
  }

  // Infer in-flight activity from recent logs (covers stale/HMR runs)
  if (!dbRunning) {
    const recent = await db
      .select()
      .from(agentEvents)
      .where(
        and(
          or(
            eq(agentEvents.kind, "watch"),
            eq(agentEvents.kind, "render"),
            eq(agentEvents.kind, "watch_error"),
          ),
          gte(agentEvents.createdAt, new Date(Date.now() - 90_000)),
        ),
      )
      .orderBy(desc(agentEvents.createdAt))
      .limit(8);

    const last = recent[0];
    if (
      last &&
      !/watch cycle done|watch cancelled|watch stop requested|forced after stop/i.test(
        last.message,
      )
    ) {
      dbRunning = true;
      startedAt = startedAt ?? new Date(last.createdAt).getTime();
    }
  }

  return { dbRunning, startedAt, stopRequested, result };
}
