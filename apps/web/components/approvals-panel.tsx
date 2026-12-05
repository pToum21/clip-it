"use client";

import { useEffect, useState } from "react";
import { engagementLabel } from "@/lib/format";
import { formatEventMessage } from "@/lib/watch-errors";
import { SketchArt } from "@/components/sketch-art";

type JobRow = {
  job: {
    id: string;
    state: string;
    payload: {
      title?: string;
      caption?: string;
      hook?: string;
      previewUrl?: string;
      sourceUrl?: string;
      durationSeconds?: number;
      rankScore?: number;
      rankWhy?: string;
      llm?: { model?: string; captionGenerated?: boolean; reason?: string };
      engagement?: {
        viewCount?: number;
        likeCount?: number;
        commentCount?: number;
        channelFollowerCount?: number;
      };
    };
    error?: string | null;
    createdAt: string;
  };
  owned: { handle: string; platform: string } | null;
  source: { handle: string; platform: string } | null;
};

type LiveEvent = {
  id: string;
  kind: string;
  message: string;
  createdAt: string;
};

type WatchStatus = {
  running: boolean;
  startedAt: number | null;
  result: {
    discovered: number;
    createdJobs: number;
    skippedLong: number;
    cancelled?: boolean;
  } | null;
  error: string | null;
};

export function ApprovalsPanel() {
  const [rows, setRows] = useState<JobRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [runningWatch, setRunningWatch] = useState(false);
  const [watchStartedAt, setWatchStartedAt] = useState<number | null>(null);
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [stopping, setStopping] = useState(false);

  async function loadJobs() {
    try {
      const res = await fetch("/api/jobs?state=awaiting_approval");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load jobs");
      setRows(data.jobs ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    }
  }

  async function loadWatchStatus() {
    try {
      const res = await fetch("/api/watch/status");
      const data = (await res.json()) as WatchStatus & { ok?: boolean };
      if (!res.ok) return;

      const wasRunning = runningWatch;
      setRunningWatch(Boolean(data.running));
      setWatchStartedAt(data.startedAt);

      if (data.running) {
        setStopping(false);
      } else if (wasRunning && data.result) {
        const jobs = data.result.createdJobs ?? 0;
        const skipped = data.result.skippedLong ?? 0;
        if (data.result.cancelled) {
          setError(
            `Watch stopped — queued ${jobs} clip${jobs === 1 ? "" : "s"} before cancel (skippedLong=${skipped}).`,
          );
        } else if (jobs === 0) {
          setError(
            `Watch finished — 0 new clips (already reviewed or over length cap). skippedLong=${skipped}.`,
          );
        } else {
          setError(null);
        }
        setStopping(false);
      } else if (data.error) {
        setError(data.error);
        setStopping(false);
      }
    } catch {
      // ignore
    }
  }

  async function loadEvents() {
    if (!watchStartedAt) return;
    try {
      const res = await fetch("/api/events");
      const data = await res.json();
      if (!res.ok) return;
      const kinds = new Set(["watch", "watch_error", "render", "job_error", "llm"]);
      const next = ((data.events ?? []) as LiveEvent[])
        .filter((e) => kinds.has(e.kind) && new Date(e.createdAt).getTime() >= watchStartedAt - 1500)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 30)
        .map((e) => ({
          ...e,
          message: formatEventMessage(e.kind, e.message),
        }));
      setLiveEvents(next);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadJobs();
    void loadWatchStatus();
    const id = setInterval(() => {
      void loadJobs();
      void loadWatchStatus();
    }, 2500);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!runningWatch || !watchStartedAt) return;
    setElapsedSec(Math.max(0, Math.floor((Date.now() - watchStartedAt) / 1000)));
    void loadEvents();
    const clock = setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - watchStartedAt) / 1000)));
    }, 1000);
    const eventsTimer = setInterval(() => {
      void loadEvents();
      void loadJobs();
    }, 1200);
    return () => {
      clearInterval(clock);
      clearInterval(eventsTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningWatch, watchStartedAt]);

  async function act(
    jobId: string,
    action: "approve" | "reject",
    caption?: string,
    rejectReason?: string,
  ) {
    setBusyId(jobId);
    try {
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, caption, rejectReason }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Action failed");
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusyId(null);
    }
  }

  async function runWatch() {
    setError(null);
    setLiveEvents([]);
    setStopping(false);
    try {
      const res = await fetch("/api/watch/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limitPerSource: 20 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Watch failed");
      setRunningWatch(true);
      setWatchStartedAt(data.startedAt ?? Date.now());
      if (data.alreadyRunning) {
        setError("Watch already running in the background — rejoined live status.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Watch failed");
      setRunningWatch(false);
    }
  }

  async function stopWatch() {
    setStopping(true);
    try {
      const res = await fetch("/api/watch/stop", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Stop failed");
      setError("Stop requested — finishing current download/edit, then cancelling.");
    } catch (err) {
      setStopping(false);
      setError(err instanceof Error ? err.message : "Stop failed");
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs muted normal-case tracking-normal max-w-2xl">
          Watch runs in the background — leave the page anytime. Clips appear here as each source
          finishes so you can approve/reject while scanning continues.
        </p>
        <div className="flex flex-wrap gap-2">
          {runningWatch ? (
            <button
              type="button"
              className="ghost-btn"
              disabled={stopping}
              onClick={() => void stopWatch()}
            >
              {stopping ? "/STOPPING…" : "/STOP WATCH"}
            </button>
          ) : null}
          <button
            type="button"
            className="stamp-btn-mark"
            onClick={() => void runWatch()}
            disabled={runningWatch}
          >
            {runningWatch ? "/WATCHING…" : "/RUN WATCH NOW"}
          </button>
        </div>
      </div>

      {error ? (
        <div className="panel p-3 text-xs normal-case tracking-normal break-words">{error}</div>
      ) : null}

      {runningWatch ? (
        <section className="panel p-6 scratch-in relative overflow-hidden">
          <SketchArt
            piece="cloud"
            tone="ghost"
            className="absolute -right-16 -top-20 w-56 sm:w-72 cloud-drift"
          />
          <div className="relative space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-[10px] muted mb-2">/WATCH CYCLE</div>
                <h2 className="font-display text-2xl sm:text-3xl tracking-[0.08em] sm:tracking-[0.1em] flicker mark-text">
                  SCANNING SOURCES
                </h2>
              </div>
              <span className="ghost-btn" data-tone="mark" data-active="true">
                {elapsedSec}s
              </span>
            </div>

            <p className="text-sm normal-case tracking-normal">
              Background run — safe to leave this page. Renders drop into the queue below as each
              source completes.
            </p>

            <div className="h-2 border border-ink bg-white/40 overflow-hidden">
              <div
                className="h-full bg-mark transition-all duration-700"
                style={{ width: `${Math.min(92, 8 + (elapsedSec % 80))}%` }}
              />
            </div>

            <ul className="space-y-2 text-xs max-h-[280px] overflow-y-auto">
              {liveEvents.length === 0 ? (
                <li className="muted normal-case tracking-normal">
                  Waiting for this cycle’s events…
                </li>
              ) : (
                liveEvents.map((event) => (
                  <li key={event.id} className="border border-ink/25 bg-white/45 px-3 py-2">
                    <div className="flex justify-between gap-3 text-[10px] muted">
                      <span>{event.kind}</span>
                      <span>{new Date(event.createdAt).toLocaleTimeString()}</span>
                    </div>
                    <div className="mt-1 normal-case tracking-normal break-words">
                      {event.message}
                    </div>
                  </li>
                ))
              )}
            </ul>

            {rows.length > 0 ? (
              <p className="text-[10px] muted normal-case tracking-normal">
                {rows.length} ready below — approve/reject anytime while scan continues.
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      {!runningWatch && rows.length === 0 ? (
        <section className="panel p-8 text-center relative overflow-hidden">
          <SketchArt tone="stamp" className="mx-auto mb-4 h-28 w-28 sm:h-36 sm:w-36 stamp-drop" />
          <div className="relative">
            <div className="text-[10px] muted mb-3">/QUEUE EMPTY</div>
            <h2 className="font-display text-3xl tracking-[0.1em] mb-3">NO RENDERS WAITING</h2>
            <p className="text-sm normal-case tracking-normal muted max-w-lg mx-auto">
              Add YouTube sources on /WATCHLIST, then hit /RUN WATCH NOW. Past decisions live on
              /HISTORY.
            </p>
          </div>
        </section>
      ) : null}

      {rows.length > 0 ? (
        <div className="grid gap-4">
          {rows.map(({ job, owned, source }) => (
            <article
              key={job.id}
              className="panel p-3 sm:p-4 grid gap-4 min-w-0 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]"
            >
              <div className="aspect-[9/16] max-h-[420px] w-full max-w-sm mx-auto lg:mx-0 overflow-hidden bg-transparent">
                {job.payload.previewUrl ? (
                  <video
                    className="h-full w-full object-contain"
                    src={job.payload.previewUrl}
                    controls
                    playsInline
                  />
                ) : (
                  <div className="h-full grid place-items-center text-xs muted">NO PREVIEW</div>
                )}
              </div>
              <div className="space-y-3 text-xs">
                <div>
                  <div className="text-[10px] muted">
                    /{owned?.platform} · {owned?.handle}
                  </div>
                  <h2 className="font-display text-2xl tracking-[0.08em] normal-case">
                    {job.payload.hook ?? job.payload.title ?? "Untitled clip"}
                  </h2>
                  <p className="muted normal-case tracking-normal mt-1">
                    source {source?.handle ?? "—"} · {new Date(job.createdAt).toLocaleString()}
                  </p>
                  {job.payload.title ? (
                    <p className="mt-1 text-[10px] muted normal-case tracking-normal">
                      <span className="mark-text">/OG</span> {job.payload.title}
                    </p>
                  ) : null}
                  <p className="mt-2 text-[11px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5">
                    {engagementLabel(job.payload.engagement)}
                    {job.payload.durationSeconds != null
                      ? ` · ${Math.round(job.payload.durationSeconds)}s`
                      : ""}
                    {job.payload.rankScore != null
                      ? ` · score ${job.payload.rankScore.toFixed(2)}`
                      : ""}
                    {job.payload.llm?.captionGenerated ? " · llm caption" : " · drafting caption…"}
                  </p>
                  {job.payload.rankWhy ? (
                    <p className="mt-2 text-[11px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5">
                      /WHY QUEUED · {job.payload.rankWhy}
                    </p>
                  ) : null}
                  {job.payload.llm?.reason ? (
                    <p className="mt-2 text-[11px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5">
                      /WHY CAPTION · {job.payload.llm.reason}
                    </p>
                  ) : null}
                </div>
                <label className="block text-[10px]">
                  /CAPTION
                  <textarea
                    id={`caption-${job.id}`}
                    key={`caption-${job.id}-${job.payload.llm?.captionGenerated ? "llm" : "og"}-${(job.payload.caption ?? "").slice(0, 24)}`}
                    className="mt-1 w-full min-h-24 border border-ink bg-transparent p-2 normal-case tracking-normal"
                    defaultValue={job.payload.caption ?? ""}
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="stamp-btn-mark"
                    disabled={busyId === job.id}
                    onClick={() => {
                      const el = document.getElementById(
                        `caption-${job.id}`,
                      ) as HTMLTextAreaElement | null;
                      void act(job.id, "approve", el?.value);
                    }}
                  >
                    /APPROVE
                  </button>
                  {(
                    [
                      ["wrong game", "wrong_game"],
                      ["too long", "too_long"],
                      ["bad hook", "bad_hook"],
                      ["duplicate", "duplicate"],
                    ] as const
                  ).map(([label, reason]) => (
                    <button
                      key={reason}
                      type="button"
                      className="ghost-btn"
                      disabled={busyId === job.id}
                      onClick={() => void act(job.id, "reject", undefined, reason)}
                    >
                      /REJECT · {label.toUpperCase()}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="ghost-btn"
                    disabled={busyId === job.id}
                    onClick={() => void act(job.id, "reject")}
                  >
                    /REJECT
                  </button>
                  {job.payload.sourceUrl ? (
                    <a
                      className="ghost-btn"
                      href={job.payload.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      /SOURCE
                    </a>
                  ) : null}
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : null}
    </div>
  );
}
