"use client";

import { useCallback, useEffect, useState } from "react";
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

export function MentorsPanel() {
  const [accounts, setAccounts] = useState<MentorStatus[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [runPhase, setRunPhase] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch("/api/brain/mentor-observe");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Failed to load mentor status");
    setAccounts(data.accounts ?? []);
  }, []);

  useEffect(() => {
    void load()
      .catch((err) => setError(err instanceof Error ? err.message : "Load failed"))
      .finally(() => setLoading(false));
  }, [load]);

  async function runObserve(ownedAccountId?: string) {
    setRunning(true);
    setError(null);
    setRunPhase("Starting observe — scanning mentor timelines for new posts…");
    try {
      const res = await fetch("/api/brain/mentor-observe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ownedAccountId }),
      });
      setRunPhase("Finishing — refreshing briefs…");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Observe failed");
      const inserted = typeof data.inserted === "number" ? data.inserted : 0;
      const skipped =
        typeof data.skippedKnown === "number"
          ? data.skippedKnown
          : typeof data.results?.[0]?.skippedKnown === "number"
            ? data.results[0].skippedKnown
            : null;
      const via = typeof data.via === "string" ? data.via : "local";
      setLastRun(
        skipped != null
          ? `Last run (+${inserted} new · ${skipped} already known · via ${via})`
          : `Last run (+${inserted} new · via ${via})`,
      );
      setRunPhase("Updating Mentors view…");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Observe failed");
    } finally {
      setRunPhase(null);
      setRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl tracking-[0.08em]">/MENTORS</h1>
          <p className="muted normal-case tracking-normal max-w-xl">
            V2 phase 1 — learn only. Watch up to 8 X mentors for ~7 days from your connected account
            (@Throwseidon). Worker auto-scans about every 30 minutes for new posts only.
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

      {running ? (
        <div className="panel p-4 border-ink/40 bg-white/55 space-y-2">
          <div className="text-[10px] muted">/OBSERVE IN PROGRESS</div>
          <p className="text-sm normal-case tracking-normal">{runPhase ?? "Working…"}</p>
          <p className="text-[11px] muted normal-case tracking-normal">
            This can take 30–90s on first/manual runs. Incremental scans only process new tweets.
          </p>
          <div className="h-1.5 w-full border border-ink/30 overflow-hidden">
            <div className="h-full w-1/3 bg-ink/70 animate-pulse" />
          </div>
        </div>
      ) : null}

      {lastRun && !running ? (
        <p className="text-[11px] muted normal-case tracking-normal">{lastRun}</p>
      ) : null}

      {error ? (
        <p className="text-xs normal-case tracking-normal border border-ink/30 bg-white/40 px-3 py-2">
          {error}
        </p>
      ) : null}

      {loading ? <p className="muted text-xs">Loading…</p> : null}

      {!loading && accounts.length === 0 ? (
        <section className="panel p-6 space-y-3">
          <SketchArt piece="glyph" tone="stamp" className="w-24" />
          <p className="normal-case tracking-normal">
            Add an X owned account, connect OAuth, then put up to 8 mentors on /WATCHLIST.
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
                {account.blendedBrief.topWhyTags.map((t) => (
                  <li key={t.tag} className="border border-ink/20 bg-white/40 px-2 py-1">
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
                {account.blendedBrief.sampleHooks.map((h) => (
                  <li key={h.slice(0, 40)} className="border border-ink/15 bg-white/30 px-2 py-1">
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
                  Add mentors on /WATCHLIST (max 8).
                </li>
              ) : null}
            </ul>
          </div>
        </section>
      ))}
    </div>
  );
}
