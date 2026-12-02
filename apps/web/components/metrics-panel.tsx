"use client";

import { useEffect, useState } from "react";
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
};

export function MetricsPanel() {
  const [intel, setIntel] = useState<Intel | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const res = await fetch("/api/intel");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load metrics");
      setIntel(data.intel);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const d = intel?.decisions;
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
            Training metrics from Clipsey decisions. Platform views/follows still need publish
            adapters later.
          </p>
          <button type="button" className="stamp-btn" onClick={() => void load()}>
            /REFRESH
          </button>
        </div>
      </div>

      {error ? <div className="panel p-3 text-xs normal-case tracking-normal">{error}</div> : null}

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
