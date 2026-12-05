"use client";

import { useEffect, useState } from "react";
import { formatCount } from "@/lib/format";
import { SketchArt } from "@/components/sketch-art";

type Intel = {
  decisions: {
    approve: number;
    reject: number;
    skipLong: number;
    published: number;
    totalTaste: number;
    approveRate: number | null;
  };
  durations: Array<{
    bucket: string;
    approve: number;
    reject: number;
    total: number;
    approveRate: number;
  }>;
  queue: { awaitingApproval: number };
  sources: Array<{ handle: string; total: number }>;
  posted?: {
    postedWithExternalId: number;
    postsWithStats: number;
    totals: { viewCount: number; likeCount: number; commentCount: number };
    recent: Array<{
      jobId: string;
      platform: string;
      handle: string;
      title: string;
      viewCount?: number;
      likeCount?: number;
      commentCount?: number;
      fetchedAt?: string;
    }>;
  };
  performanceLeaders?: {
    topSources: Array<{ handle: string; avgViews: number; posts: number }>;
    topNiches: Array<{ tag: string; avgViews: number; posts: number }>;
  };
};

export function MetricsPanel() {
  const [intel, setIntel] = useState<Intel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadIntel() {
    const res = await fetch("/api/intel");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Failed to load metrics");
    setIntel(data.intel);
  }

  async function load(opts?: { sync?: boolean }) {
    setBusy(true);
    setError(null);
    try {
      if (opts?.sync) {
        const syncRes = await fetch("/api/metrics/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force: true }),
        });
        const syncData = await syncRes.json();
        if (!syncRes.ok) throw new Error(syncData.error ?? "Metrics sync failed");
        const s = syncData.sync;
        setSyncNote(
          `Synced ${s.refreshed}/${s.checked} posts` +
            (s.errors?.length ? ` · ${s.errors.length} error(s)` : ""),
        );
      }
      await loadIntel();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void load({ sync: true });
  }, []);

  const d = intel?.decisions;
  const posted = intel?.posted;
  const approveRate =
    d?.approveRate == null ? "—" : `${(d.approveRate * 100).toFixed(0)}%`;

  return (
    <div className="space-y-4">
      <div className="relative overflow-hidden panel p-4">
        <SketchArt
          piece="glyph"
          tone="ghost"
          className="absolute -right-6 -bottom-10 w-40 sm:w-52 rotate-[28deg] float-tilt"
        />
        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs muted normal-case tracking-normal max-w-3xl">
            Taste decisions plus owned X/YouTube post performance pulled back into Clipsey.
          </p>
          <button
            type="button"
            className="stamp-btn"
            disabled={busy}
            onClick={() => void load({ sync: true })}
          >
            {busy ? "/SYNCING…" : "/REFRESH METRICS"}
          </button>
        </div>
        {syncNote ? (
          <p className="relative mt-2 text-[10px] muted normal-case tracking-normal">{syncNote}</p>
        ) : null}
      </div>

      {error ? <div className="panel p-3 text-xs normal-case tracking-normal">{error}</div> : null}

      <div className="grid gap-3 md:grid-cols-3">
        {[
          ["Owned views", posted ? formatCount(posted.totals.viewCount) : "—"],
          ["Owned likes", posted ? formatCount(posted.totals.likeCount) : "—"],
          [
            "Posts with stats",
            posted ? `${posted.postsWithStats}/${posted.postedWithExternalId}` : "—",
          ],
        ].map(([label, value]) => (
          <div key={label} className="panel p-4">
            <div className="text-[10px] muted">{label}</div>
            <div className="font-display text-3xl tracking-[0.08em] mt-2">{value}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {[
          ["Approve rate", approveRate],
          ["Decisions", d ? String(d.totalTaste) : "—"],
          ["Awaiting approval", intel ? String(intel.queue.awaitingApproval) : "—"],
        ].map(([label, value]) => (
          <div key={label} className="panel p-4">
            <div className="text-[10px] muted">{label}</div>
            <div className="font-display text-3xl tracking-[0.08em] mt-2">{value}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-3 md:grid-cols-4">
        {[
          ["Approved", d?.approve ?? 0],
          ["Rejected", d?.reject ?? 0],
          ["Published", d?.published ?? 0],
          ["Skipped long", d?.skipLong ?? 0],
        ].map(([label, value]) => (
          <div key={label as string} className="panel p-4">
            <div className="text-[10px] muted">{label as string}</div>
            <div className="font-display text-2xl tracking-[0.08em] mt-2">{value as number}</div>
          </div>
        ))}
      </div>

      <section className="panel p-4">
        <div className="text-[10px] muted mb-3">/RECENT OWNED POSTS</div>
        <ul className="space-y-2 text-xs">
          {(posted?.recent ?? []).map((row) => (
            <li
              key={row.jobId}
              className="flex flex-col gap-1 border border-ink/20 bg-white/35 px-2 py-1.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <span className="normal-case tracking-normal line-clamp-2">
                /{row.platform} · {row.handle} — {row.title}
              </span>
              <span className="muted shrink-0">
                {row.viewCount != null ? `${formatCount(row.viewCount)} views` : "—"}
                {row.likeCount != null ? ` · ${formatCount(row.likeCount)} likes` : ""}
              </span>
            </li>
          ))}
          {!posted?.recent?.length ? (
            <li className="muted normal-case tracking-normal">
              No owned post stats yet. Post from /HISTORY, then /REFRESH METRICS.
            </li>
          ) : null}
        </ul>
      </section>

      <div className="grid gap-3 lg:grid-cols-2">
        <section className="panel p-4">
          <div className="text-[10px] muted mb-3">/WHAT WORKED · SOURCES</div>
          <ul className="space-y-2 text-xs">
            {(intel?.performanceLeaders?.topSources ?? []).map((s) => (
              <li
                key={s.handle}
                className="flex items-center justify-between gap-3 border border-ink/20 bg-white/35 px-2 py-1.5"
              >
                <span className="normal-case tracking-normal">{s.handle}</span>
                <span className="muted">
                  ~{formatCount(s.avgViews)} avg · {s.posts} posts
                </span>
              </li>
            ))}
            {!intel?.performanceLeaders?.topSources?.length ? (
              <li className="muted normal-case tracking-normal">
                Post + sync metrics to learn which sources win for you.
              </li>
            ) : null}
          </ul>
        </section>
        <section className="panel p-4">
          <div className="text-[10px] muted mb-3">/WHAT WORKED · NICHES</div>
          <ul className="space-y-2 text-xs">
            {(intel?.performanceLeaders?.topNiches ?? []).map((n) => (
              <li
                key={n.tag}
                className="flex items-center justify-between gap-3 border border-ink/20 bg-white/35 px-2 py-1.5"
              >
                <span>{n.tag}</span>
                <span className="muted">
                  ~{formatCount(n.avgViews)} avg · {n.posts} posts
                </span>
              </li>
            ))}
            {!intel?.performanceLeaders?.topNiches?.length ? (
              <li className="muted normal-case tracking-normal">No niche performance yet.</li>
            ) : null}
          </ul>
        </section>
      </div>

      <section className="panel p-4">
        <div className="text-[10px] muted mb-3">/DURATION BUCKETS</div>
        <ul className="space-y-2 text-xs">
          {(intel?.durations ?? []).map((bucket) => (
            <li
              key={bucket.bucket}
              className="flex items-center justify-between gap-3 border border-ink/20 bg-white/35 px-2 py-1.5"
            >
              <span>{bucket.bucket}</span>
              <span className="muted">
                {(bucket.approveRate * 100).toFixed(0)}% approve · {bucket.total} clips
              </span>
            </li>
          ))}
          {!intel?.durations?.length ? (
            <li className="muted normal-case tracking-normal">No duration-tagged decisions yet.</li>
          ) : null}
        </ul>
      </section>
    </div>
  );
}
