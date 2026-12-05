"use client";

import { useEffect, useState } from "react";
import { SketchArt } from "@/components/sketch-art";

type Insight = {
  kind: string;
  headline: string;
  detail: string;
  confidence: number;
};

type Intel = {
  decisions: {
    approve: number;
    reject: number;
    skipLong: number;
    published: number;
    totalTaste: number;
    approveRate: number | null;
  };
  sources: Array<{
    handle: string;
    platform: string;
    approve: number;
    reject: number;
    total: number;
    approveRate: number;
  }>;
  niches: Array<{
    tag: string;
    approve: number;
    reject: number;
    total: number;
    approveRate: number;
  }>;
  insights: Insight[];
  brandBriefs?: Array<{
    handle: string;
    platform: string;
    brief: { summary?: string; doList?: string[]; dontList?: string[] } | null;
  }>;
  sourceScorecards?: Array<{
    handle: string;
    platform: string;
    scorecard: {
      medianViews?: number;
      sampleSize?: number;
      bestDurationBucket?: string;
      topTitleCues?: string[];
    } | null;
  }>;
  performanceLeaders?: {
    topSources: Array<{ handle: string; avgViews: number; posts: number }>;
    topNiches: Array<{ tag: string; avgViews: number; posts: number }>;
  };
};

export function PatternsPanel() {
  const [intel, setIntel] = useState<Intel | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const res = await fetch("/api/intel");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load intel");
      setIntel(data.intel);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    }
  }

  async function reflect() {
    setError(null);
    try {
      const res = await fetch("/api/brain/reflect", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Reflect failed");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reflect failed");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs muted normal-case tracking-normal max-w-3xl">
          Taste + owned performance + source scorecards — Clipsey’s working beliefs. Run /REFLECT
          BRAND after enough History.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="ghost-btn"
            onClick={() => void reflect()}
          >
            /REFLECT BRAND
          </button>
          <button type="button" className="stamp-btn" onClick={() => void load()}>
            /REFRESH
          </button>
        </div>
      </div>

      {error ? <div className="panel p-3 text-xs normal-case tracking-normal">{error}</div> : null}

      {!intel ? (
        <div className="panel p-4 text-xs muted normal-case tracking-normal">Loading patterns…</div>
      ) : intel.decisions.totalTaste === 0 ? (
        <section className="panel p-8 text-center relative overflow-hidden">
          <SketchArt
            piece="glyph"
            tone="stamp"
            className="mx-auto mb-4 h-28 w-28 sm:h-36 sm:w-36 rotate-[-18deg] stamp-drop"
          />
          <div className="relative">
            <div className="text-[10px] muted mb-3">/NO SIGNAL YET</div>
            <h2 className="font-display text-3xl tracking-[0.1em] mb-3">APPROVE & REJECT FIRST</h2>
            <p className="text-sm normal-case tracking-normal muted max-w-lg mx-auto">
              Patterns appear after you make taste decisions on /APPROVALS.
            </p>
          </div>
        </section>
      ) : (
        <>
          <div className="grid gap-3">
            {intel.insights.map((insight, idx) => (
              <article key={`${insight.kind}-${idx}`} className="panel p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] mb-2">
                  <span>/{insight.kind.toUpperCase()}</span>
                  <span className="muted">
                    conf {(insight.confidence * 100).toFixed(0)}%
                  </span>
                </div>
                <h2 className="font-display text-xl tracking-[0.06em] normal-case mb-2">
                  {insight.headline}
                </h2>
                <p className="text-sm normal-case tracking-normal muted">{insight.detail}</p>
              </article>
            ))}
          </div>

          {(intel.brandBriefs ?? []).some(
            (b) => b.brief?.summary || b.brief?.doList?.length || b.brief?.dontList?.length,
          ) ? (
            <section className="panel p-4">
              <div className="text-[10px] muted mb-3">/CLIPSEY CURRENTLY BELIEVES</div>
              <ul className="space-y-2 text-xs">
                {(intel.brandBriefs ?? [])
                  .filter((b) => b.brief?.summary || b.brief?.doList?.length || b.brief?.dontList?.length)
                  .map((b) => (
                    <li key={b.handle} className="border border-ink/20 bg-white/35 px-2 py-1.5 space-y-1">
                      <div className="text-[10px] muted">
                        {b.handle} · {b.platform}
                      </div>
                      {b.brief?.summary ? (
                        <p className="normal-case tracking-normal">{b.brief.summary}</p>
                      ) : null}
                      {b.brief?.doList?.length ? (
                        <p className="normal-case tracking-normal muted">
                          do: {b.brief.doList.join(" · ")}
                        </p>
                      ) : null}
                      {b.brief?.dontList?.length ? (
                        <p className="normal-case tracking-normal muted">
                          don&apos;t: {b.brief.dontList.join(" · ")}
                        </p>
                      ) : null}
                    </li>
                  ))}
              </ul>
            </section>
          ) : null}

          <section className="panel p-4">
            <div className="text-[10px] muted mb-3">/SOURCE SCORECARDS</div>
            <ul className="space-y-2 text-xs">
              {(intel.sourceScorecards ?? [])
                .filter((s) => s.scorecard?.sampleSize)
                .slice(0, 8)
                .map((s) => (
                  <li
                    key={s.handle}
                    className="flex items-center justify-between gap-3 border border-ink/20 bg-white/35 px-2 py-1.5"
                  >
                    <span className="normal-case tracking-normal">
                      {s.handle} · {s.platform}
                    </span>
                    <span className="muted">
                      med {Math.round(s.scorecard?.medianViews ?? 0).toLocaleString()} views · n=
                      {s.scorecard?.sampleSize}
                      {s.scorecard?.bestDurationBucket
                        ? ` · ${s.scorecard.bestDurationBucket}s`
                        : ""}
                    </span>
                  </li>
                ))}
              {!(intel.sourceScorecards ?? []).some((s) => s.scorecard?.sampleSize) ? (
                <li className="muted normal-case tracking-normal">
                  Run watch cycles to build source baselines.
                </li>
              ) : null}
            </ul>
          </section>

          <div className="grid gap-3 lg:grid-cols-2">
            <section className="panel p-4">
              <div className="text-[10px] muted mb-3">/SOURCES BY TASTE</div>
              <ul className="space-y-2 text-xs">
                {intel.sources.slice(0, 8).map((s) => (
                  <li
                    key={s.handle}
                    className="flex items-center justify-between gap-3 border border-ink/20 bg-white/35 px-2 py-1.5"
                  >
                    <span className="normal-case tracking-normal">
                      {s.handle} · {s.platform}
                    </span>
                    <span className="muted">
                      {(s.approveRate * 100).toFixed(0)}% · {s.approve}/{s.total}
                    </span>
                  </li>
                ))}
                {intel.sources.length === 0 ? (
                  <li className="muted normal-case tracking-normal">No source-linked decisions yet.</li>
                ) : null}
              </ul>
            </section>

            <section className="panel p-4">
              <div className="text-[10px] muted mb-3">/NICHES BY TASTE</div>
              <ul className="space-y-2 text-xs">
                {intel.niches.slice(0, 8).map((n) => (
                  <li
                    key={n.tag}
                    className="flex items-center justify-between gap-3 border border-ink/20 bg-white/35 px-2 py-1.5"
                  >
                    <span className="normal-case tracking-normal">{n.tag}</span>
                    <span className="muted">
                      {(n.approveRate * 100).toFixed(0)}% · {n.approve}/{n.total}
                    </span>
                  </li>
                ))}
                {intel.niches.length === 0 ? (
                  <li className="muted normal-case tracking-normal">
                    Niche tags will fill as sourced jobs include niches in outcomes.
                  </li>
                ) : null}
              </ul>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
