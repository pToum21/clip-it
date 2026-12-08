"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SketchArt } from "@/components/sketch-art";

type MentorStatus = {
  ownedAccountId: string;
  handle: string;
  platform: string;
  observeDayLabel: string;
  observeDays: number;
  learningComplete: boolean;
  eventCount: number;
  actionQueueEnabled: number;
  lastIngestedAt?: string | null;
  lastObserveAt?: string | null;
  lastObserveMessage?: string | null;
  briefUpdatedAt?: string | null;
  blendedBrief: {
    summary?: string;
    cadence?: {
      postsPerDay?: number;
      quotesPerDay?: number;
      repostsPerDay?: number;
      repliesPerDay?: number;
      peakHoursEt?: number[];
      mediaShare?: number;
    };
    topWhyTags?: Array<{ tag: string; count: number }>;
    toneNotes?: string[];
    sampleHooks?: string[];
    ownThreadReplyNotes?: string[];
  } | null;
  mentors: Array<{
    id: string;
    handle: string;
    eventCount: number;
    brief: { summary?: string; cadence?: { postsPerDay?: number } } | null;
  }>;
};

type LogLine = { id: number; level: "info" | "warn" | "error"; message: string; at: string };
type Toast = { id: number; message: string };

function formatUpdatedAt(iso?: string | null) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function MentorsPanel() {
  const [accounts, setAccounts] = useState<MentorStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [runPhase, setRunPhase] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<string | null>(null);
  const [logsOpen, setLogsOpen] = useState(true);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const logId = useRef(0);
  const toastId = useRef(0);

  const pushLog = useCallback((message: string, level: LogLine["level"] = "info") => {
    // Unique even under React Strict Mode double-invokes.
    const id = ++logId.current * 100000 + (Date.now() % 100000);
    setLogs((prev) =>
      [
        ...prev,
        {
          id,
          level,
          message,
          at: new Date().toLocaleTimeString(),
        },
      ].slice(-200),
    );
    setRunPhase(message);
  }, []);

  const pushToast = useCallback((message: string) => {
    const id = ++toastId.current * 100000 + (Date.now() % 100000);
    setToasts((prev) => [...prev, { id, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6500);
  }, []);

  const load = useCallback(async () => {
    const res = await fetch(`/api/brain/mentor-observe?_=${Date.now()}`, {
      cache: "no-store",
      headers: { "cache-control": "no-cache" },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Failed to load mentor status");
    setAccounts(data.accounts ?? []);
  }, []);

  useEffect(() => {
    void load()
      .catch((err) => pushToast(err instanceof Error ? err.message : "Load failed"))
      .finally(() => setLoading(false));
  }, [load, pushToast]);

  useEffect(() => {
    if (logsOpen) logEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [logs, logsOpen]);

  async function runObserve(ownedAccountId?: string) {
    setRunning(true);
    setLogs([]);
    setLogsOpen(true);
    setRunPhase("Starting observe…");
    pushLog("Starting observe — opening live log stream…");
    try {
      const res = await fetch("/api/brain/mentor-observe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ownedAccountId, stream: true }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `Observe failed (${res.status})`);
      }
      if (!res.body) throw new Error("No observe stream from server");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let donePayload: Record<string, unknown> | null = null;

      const handleStreamLine = (raw: string) => {
        const trimmed = raw.trim();
        if (!trimmed) return;
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          pushLog(trimmed, "warn");
          return;
        }
        if (event.type === "log") {
          const level =
            event.level === "error" || event.level === "warn" ? event.level : "info";
          const message = String(event.message ?? "");
          pushLog(message, level);
          if (level === "error") pushToast(message);
        } else if (event.type === "error") {
          const message = String(event.message ?? "Observe failed");
          pushLog(message, "error");
          pushToast(message);
          throw new Error(message);
        } else if (event.type === "done") {
          donePayload = event;
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) handleStreamLine(line);
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleStreamLine(buffer);

      if (!donePayload || donePayload["ok"] !== true) {
        throw new Error("Observe stream ended without success");
      }

      const inserted =
        typeof donePayload["inserted"] === "number" ? donePayload["inserted"] : 0;
      const skipped =
        typeof donePayload["skippedKnown"] === "number"
          ? donePayload["skippedKnown"]
          : 0;
      const via =
        typeof donePayload["via"] === "string" ? donePayload["via"] : "local";
      setLastRun(`Last run (+${inserted} new · ${skipped} already known · via ${via})`);
      pushLog("Updating Mentors view…");
      // Brief beat so DB write is visible, then force a fresh status fetch.
      await new Promise((r) => window.setTimeout(r, 250));
      await load();
      pushLog("Mentors view updated");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Observe failed";
      pushLog(message, "error");
      pushToast(message);
    } finally {
      setRunPhase(null);
      setRunning(false);
    }
  }

  return (
    <div className="space-y-4 relative">
      <div className="fixed bottom-20 right-4 z-50 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 lg:bottom-6">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="border border-ink bg-[var(--paper)] px-3 py-2 shadow-[3px_3px_0_rgba(0,0,0,0.25)]"
            role="alert"
          >
            <div className="text-[10px] tracking-[0.15em]" data-tone="mark">
              /ERROR
            </div>
            <p className="mt-1 text-xs normal-case tracking-normal">{toast.message}</p>
            <button
              type="button"
              className="mt-2 text-[10px] muted underline"
              onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
            >
              dismiss
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl tracking-[0.08em]">/MENTORS</h1>
          <p className="muted normal-case tracking-normal max-w-xl">
            V2 phase 1 — learn only. Watch up to 10 X mentors for ~7 days from your connected account
            (@Throwseidon). About every 29 minutes a wake ping hits Railway; the worker scans ~1 minute after.
          </p>
        </div>
        <button
          type="button"
          className="stamp-btn"
          disabled={running}
          onClick={() => void runObserve()}
        >
          {running ? "/OBSERVING…" : "/RUN OBSERVE NOW"}
        </button>
      </div>

      {running || logs.length > 0 ? (
        <div className="panel p-4 border-ink/40 bg-white/55 space-y-2">
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 text-left"
            onClick={() => setLogsOpen((v) => !v)}
            aria-expanded={logsOpen}
          >
            <div>
              <div className="text-[10px] muted">/OBSERVE {running ? "IN PROGRESS" : "LOG"}</div>
              <p className="text-sm normal-case tracking-normal">
                {runPhase ?? (running ? "Working…" : "Last observe log")}
              </p>
            </div>
            <span className="ghost-btn text-[10px] shrink-0" aria-hidden>
              {logsOpen ? "▾" : "▸"} LOGS
            </span>
          </button>
          <p className="text-[11px] muted normal-case tracking-normal">
            Incremental scans only process new tweets. Expand logs to watch each mentor live.
          </p>
          {running ? (
            <div className="h-1.5 w-full border border-ink/30 overflow-hidden">
              <div className="h-full w-1/3 bg-ink/70 animate-pulse" />
            </div>
          ) : null}
          {logsOpen ? (
            <div className="mt-2 max-h-56 overflow-y-auto border border-ink/20 bg-white/40 px-2 py-2 font-mono text-[11px] normal-case tracking-normal">
              {logs.map((line) => (
                <div
                  key={line.id}
                  className={
                    line.level === "error"
                      ? "text-[color:var(--mark,#b42318)]"
                      : line.level === "warn"
                        ? "opacity-80"
                        : "muted"
                  }
                >
                  <span className="opacity-60">{line.at}</span> {line.message}
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          ) : null}
        </div>
      ) : null}

      {lastRun && !running ? (
        <p className="text-[11px] muted normal-case tracking-normal">{lastRun}</p>
      ) : null}

      {loading ? <p className="muted text-xs">Loading…</p> : null}

      {!loading && accounts.length === 0 ? (
        <section className="panel p-6 space-y-3">
          <SketchArt piece="glyph" tone="stamp" className="w-24" />
          <p className="normal-case tracking-normal">
            Add an X owned account, connect OAuth, then put up to 10 mentors on /WATCHLIST.
          </p>
        </section>
      ) : null}

      {accounts.map((account) => (
        <section key={account.ownedAccountId} className="panel p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-[10px] muted">
                /{account.platform} · {account.handle}
              </div>
              <h2 className="font-display text-2xl tracking-[0.08em]">
                {account.observeDayLabel.toUpperCase()}
              </h2>
              <p className="text-xs muted normal-case tracking-normal">
                {account.eventCount} events ingested · action queue{" "}
                {account.actionQueueEnabled ? "ON (should be off)" : "OFF"}
                {account.learningComplete ? " · observe window complete" : ""}
              </p>
              {formatUpdatedAt(account.lastObserveAt) ? (
                <p className="text-[11px] muted normal-case tracking-normal">
                  Last scan (manual or auto) {formatUpdatedAt(account.lastObserveAt)}
                  {account.lastObserveMessage
                    ? ` · ${account.lastObserveMessage}`
                    : ""}
                </p>
              ) : (
                <p className="text-[11px] muted normal-case tracking-normal">
                  Last scan — not yet
                </p>
              )}
              {formatUpdatedAt(account.lastIngestedAt) ? (
                <p className="text-[11px] muted normal-case tracking-normal">
                  Last new post saved {formatUpdatedAt(account.lastIngestedAt)}
                </p>
              ) : formatUpdatedAt(account.briefUpdatedAt) ? (
                <p className="text-[11px] muted normal-case tracking-normal">
                  Brief updated {formatUpdatedAt(account.briefUpdatedAt)} · no posts saved yet
                </p>
              ) : (
                <p className="text-[11px] muted normal-case tracking-normal">
                  Last new post saved — not yet
                </p>
              )}
            </div>
            <button
              type="button"
              className="ghost-btn"
              disabled={running}
              onClick={() => void runObserve(account.ownedAccountId)}
            >
              /REFRESH
            </button>
          </div>

          {account.blendedBrief ? (
            <div className="grid gap-3 lg:grid-cols-2">
              <article className="border border-ink/20 bg-white/35 px-3 py-2 space-y-2">
                <div className="text-[10px] muted">/BLENDED PERSONA</div>
                <p className="text-sm normal-case tracking-normal">
                  {account.blendedBrief.summary ?? "No summary yet — run observe."}
                </p>
                {account.blendedBrief.toneNotes?.length ? (
                  <p className="text-[11px] muted normal-case tracking-normal">
                    tone: {account.blendedBrief.toneNotes.join(" · ")}
                  </p>
                ) : null}
                {account.blendedBrief.ownThreadReplyNotes?.length ? (
                  <p className="text-[11px] muted normal-case tracking-normal">
                    own-thread: {account.blendedBrief.ownThreadReplyNotes.join(" · ")}
                  </p>
                ) : null}
              </article>
              <article className="border border-ink/20 bg-white/35 px-3 py-2 space-y-2">
                <div className="text-[10px] muted">/CADENCE</div>
                <ul className="text-xs normal-case tracking-normal space-y-1">
                  <li>
                    posts/day ~{(account.blendedBrief.cadence?.postsPerDay ?? 0).toFixed(1)}
                  </li>
                  <li>
                    quotes/day ~{(account.blendedBrief.cadence?.quotesPerDay ?? 0).toFixed(1)}
                  </li>
                  <li>
                    reposts/day ~{(account.blendedBrief.cadence?.repostsPerDay ?? 0).toFixed(1)}
                  </li>
                  <li>
                    replies/day ~{(account.blendedBrief.cadence?.repliesPerDay ?? 0).toFixed(1)}
                  </li>
                  <li>
                    peak hours ET:{" "}
                    {(account.blendedBrief.cadence?.peakHoursEt ?? []).join(", ") || "—"}
                  </li>
                  <li>
                    media share{" "}
                    {Math.round((account.blendedBrief.cadence?.mediaShare ?? 0) * 100)}%
                  </li>
                </ul>
              </article>
            </div>
          ) : account.eventCount > 0 ? (
            <p className="text-xs muted normal-case tracking-normal">
              Events are in — brief summary still building (run observe again or wait for the next
              worker tick).
            </p>
          ) : (
            <p className="text-xs muted normal-case tracking-normal">
              No brief yet — connect X OAuth and run observe.
            </p>
          )}

          {account.blendedBrief?.topWhyTags?.length ? (
            <div>
              <div className="text-[10px] muted mb-2">/WHY TAGS</div>
              <ul className="flex flex-wrap gap-2 text-[11px]">
                {account.blendedBrief.topWhyTags.map((t, i) => (
                  <li
                    key={`${account.ownedAccountId}-why-${t.tag}-${i}`}
                    className="border border-ink/20 bg-white/40 px-2 py-1"
                  >
                    {t.tag} · {t.count}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {account.blendedBrief?.sampleHooks?.length ? (
            <div>
              <div className="text-[10px] muted mb-2">/SAMPLE HOOKS</div>
              <ul className="space-y-1 text-xs normal-case tracking-normal">
                {account.blendedBrief.sampleHooks.map((h, i) => (
                  <li
                    key={`${account.ownedAccountId}-hook-${i}-${h.slice(0, 24)}`}
                    className="border border-ink/15 bg-white/30 px-2 py-1"
                  >
                    {h}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div>
            <div className="text-[10px] muted mb-2">/MENTOR ACCOUNTS</div>
            <ul className="space-y-2 text-xs">
              {account.mentors.map((m) => (
                <li
                  key={m.id}
                  className="flex items-center justify-between gap-3 border border-ink/20 bg-white/35 px-2 py-1.5"
                >
                  <span className="normal-case tracking-normal">{m.handle}</span>
                  <span className="muted">
                    {m.eventCount} events
                    {m.brief?.cadence?.postsPerDay != null
                      ? ` · ~${m.brief.cadence.postsPerDay.toFixed(1)} posts/day`
                      : ""}
                  </span>
                </li>
              ))}
              {!account.mentors.length ? (
                <li className="muted normal-case tracking-normal">
                  Add mentors on /WATCHLIST (max 10).
                </li>
              ) : null}
            </ul>
          </div>
        </section>
      ))}
    </div>
  );
}
