import { runWatchCycle } from "./pipeline";
import { isWatchStopRequested, markWatchEvent, readWatchStatusFromDb, } from "./watch-control";
const GLOBAL_KEY = "__clipsey_watch_runner__";
function state() {
    const g = globalThis;
    if (!g[GLOBAL_KEY]) {
        g[GLOBAL_KEY] = {
            running: false,
            startedAt: null,
            abort: null,
            result: null,
            error: null,
        };
    }
    return g[GLOBAL_KEY];
}
export async function getWatchStatus() {
    const mem = state();
    const dbStatus = await readWatchStatusFromDb();
    return {
        running: mem.running || dbStatus.dbRunning,
        startedAt: mem.startedAt ?? dbStatus.startedAt,
        result: mem.result ?? dbStatus.result,
        error: mem.error,
        stopRequested: dbStatus.stopRequested || Boolean(mem.abort?.signal.aborted),
        ownedAccountId: mem.ownedAccountId,
        limitPerSource: mem.limitPerSource,
    };
}
export { isWatchStopRequested };
export async function stopWatch() {
    const s = state();
    await markWatchEvent("watch_run_stop", `stop:${Date.now()}`);
    if (s.abort && s.running) {
        await markWatchEvent("watch", "watch stop requested — killing current download/edit");
        s.abort.abort();
        // Soft timeout: if child kill doesn't finish the run, clear sticky UI state
        setTimeout(() => {
            const cur = state();
            if (cur.running && cur.startedAt === s.startedAt) {
                cur.running = false;
                cur.abort = null;
                cur.result = {
                    discovered: cur.result?.discovered ?? 0,
                    createdJobs: cur.result?.createdJobs ?? 0,
                    skippedLong: cur.result?.skippedLong ?? 0,
                    cancelled: true,
                };
                void markWatchEvent("watch_run_end", JSON.stringify(cur.result));
                void markWatchEvent("watch", "watch cancelled — forced after stop timeout");
            }
        }, 8_000);
    }
    else {
        // Orphan DB "running" after redeploy/crash — nothing live to abort
        const cancelled = {
            discovered: 0,
            createdJobs: 0,
            skippedLong: 0,
            cancelled: true,
        };
        s.running = false;
        s.abort = null;
        s.result = cancelled;
        await markWatchEvent("watch_run_end", JSON.stringify(cancelled));
        await markWatchEvent("watch", "watch cancelled");
    }
    return { ok: true, stopped: true };
}
export function startWatch(options) {
    const s = state();
    if (s.running) {
        return {
            ok: true,
            alreadyRunning: true,
            startedAt: s.startedAt,
        };
    }
    const abort = new AbortController();
    const startedAt = Date.now();
    s.running = true;
    s.startedAt = startedAt;
    s.abort = abort;
    s.result = null;
    s.error = null;
    s.ownedAccountId = options?.ownedAccountId;
    s.limitPerSource = options?.limitPerSource;
    void markWatchEvent("watch_run_start", String(startedAt));
    void (async () => {
        try {
            const result = await runWatchCycle({
                ownedAccountId: options?.ownedAccountId,
                limitPerSource: options?.limitPerSource,
                repoRoot: options?.repoRoot,
                signal: abort.signal,
                runStartedAt: startedAt,
            });
            const finalResult = abort.signal.aborted || result.cancelled ? { ...result, cancelled: true } : result;
            s.result = finalResult;
            await markWatchEvent("watch_run_end", JSON.stringify(finalResult));
        }
        catch (err) {
            if (abort.signal.aborted) {
                s.result = {
                    discovered: 0,
                    createdJobs: 0,
                    skippedLong: 0,
                    cancelled: true,
                };
                await markWatchEvent("watch_run_end", JSON.stringify(s.result));
            }
            else {
                s.error = err instanceof Error ? err.message : String(err);
                await markWatchEvent("watch_run_end", JSON.stringify({
                    discovered: 0,
                    createdJobs: 0,
                    skippedLong: 0,
                    error: s.error,
                }));
            }
        }
        finally {
            s.running = false;
            s.abort = null;
        }
    })();
    return {
        ok: true,
        alreadyRunning: false,
        startedAt,
    };
}
