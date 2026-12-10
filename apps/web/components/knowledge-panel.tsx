"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CloudParticle } from "@/components/knowledge-cloud";
import {
  BlendedPersonaLab,
  type BlendedBriefLab,
} from "@/components/blended-persona-lab";
import { KIND_COLOR } from "@/components/knowledge-kind-colors";

const KnowledgeCloud = dynamic(
  () => import("@/components/knowledge-cloud").then((m) => m.KnowledgeCloud),
  {
    ssr: false,
    loading: () => (
      <div className="h-[min(62vh,560px)] w-full border border-ink/25 bg-white/40 flex items-center justify-center">
        <p className="text-xs muted">Loading knowledge cloud…</p>
      </div>
    ),
  },
);

type KnowledgePayload = {
  account: {
    ownedAccountId: string;
    handle: string;
    eventCount: number;
    observeDayLabel: string;
    blendedBrief: BlendedBriefLab | null;
    mentors: Array<{
      id: string;
      handle: string;
      eventCount: number;
    }>;
  } | null;
  particles: CloudParticle[];
  mentors: string[];
  totals?: { eventsShown: number; eventsTotal: number };
};

function formatWhen(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function KnowledgePanel() {
  const [data, setData] = useState<KnowledgePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filterMentor, setFilterMentor] = useState<string | "all">("all");
  const [filterKind, setFilterKind] = useState<string | "all">("all");

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch(`/api/brain/mentor-knowledge?limit=5000&_=${Date.now()}`, {
      cache: "no-store",
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? "Failed to load knowledge");
    setData(json);
  }, []);

  useEffect(() => {
    void load()
      .catch((err) => setError(err instanceof Error ? err.message : "Load failed"))
      .finally(() => setLoading(false));
  }, [load]);

  const selected = useMemo(
    () => data?.particles.find((p) => p.id === selectedId) ?? null,
    [data, selectedId],
  );

  const kinds = useMemo(() => {
    const set = new Set((data?.particles ?? []).map((p) => p.kind));
    return [...set].sort();
  }, [data]);

  if (loading) {
    return <p className="muted text-xs">Loading knowledge base…</p>;
  }

  if (error) {
    return (
      <section className="panel p-4 space-y-2">
        <p className="text-sm normal-case tracking-normal" data-tone="mark">
          {error}
        </p>
        <button type="button" className="ghost-btn" onClick={() => void load()}>
          /RETRY
        </button>
      </section>
    );
  }

  if (!data?.account) {
    return (
      <section className="panel p-6 space-y-2">
        <p className="normal-case tracking-normal">
          No mentor knowledge yet — connect X, add mentors on /WATCHLIST, then run observe.
        </p>
      </section>
    );
  }

  const brief = data.account.blendedBrief;
  const shown = data.totals?.eventsShown ?? data.particles.length;
  const total = data.totals?.eventsTotal ?? data.account.eventCount;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[10px] muted">
            /{data.account.handle.toUpperCase()} · {data.account.observeDayLabel.toUpperCase()}
          </div>
          <p className="text-xs muted normal-case tracking-normal">
            Showing {shown} of {total} saved events as particles · drag to orbit · click a
            particle for detail
          </p>
        </div>
        <button
          type="button"
          className="ghost-btn"
          onClick={() => {
            setLoading(true);
            void load()
              .catch((err) => setError(err instanceof Error ? err.message : "Load failed"))
              .finally(() => setLoading(false));
          }}
        >
          /RELOAD
        </button>
      </div>

      <div className="flex flex-wrap gap-3 items-center">
        <label className="text-[10px] muted">Mentor</label>
        <select
          className="border border-ink/30 bg-white/70 px-2 py-1 text-[11px] normal-case tracking-normal"
          value={filterMentor}
          onChange={(e) => {
            setFilterMentor(e.target.value);
            setSelectedId(null);
          }}
        >
          <option value="all">all</option>
          {(data.mentors.length ? data.mentors : data.account.mentors.map((m) => m.handle)).map(
            (h) => (
              <option key={h} value={h.replace(/^@/, "").toLowerCase()}>
                @{h.replace(/^@/, "")}
              </option>
            ),
          )}
        </select>
        <div className="flex flex-wrap gap-1.5 items-center">
          <span className="text-[10px] muted mr-1">Kind</span>
          <button
            type="button"
            className="kind-chip"
            data-active={filterKind === "all"}
            onClick={() => {
              setFilterKind("all");
              setSelectedId(null);
            }}
          >
            all
          </button>
          {kinds.map((k) => (
            <button
              key={k}
              type="button"
              className="kind-chip"
              data-active={filterKind === k}
              onClick={() => {
                setFilterKind(k);
                setSelectedId(null);
              }}
            >
              <span
                className="kind-chip-swatch"
                style={{ background: KIND_COLOR[k] ?? "#64748b" }}
                aria-hidden
              />
              {k}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,340px)]">
        <KnowledgeCloud
          particles={data.particles}
          selectedId={selectedId}
          onSelect={setSelectedId}
          filterMentor={filterMentor}
          filterKind={filterKind}
        />

        <aside className="panel p-4 space-y-3 min-h-[280px]">
          {selected ? (
            <>
              <div className="text-[10px] muted">/PARTICLE DETAIL</div>
              <h2 className="font-display text-xl tracking-[0.08em]">
                @{selected.mentorHandle.toUpperCase()}
              </h2>
              <p className="text-[11px] muted normal-case tracking-normal">
                {selected.kind}
                {selected.hasMedia ? " · media" : ""}
                {selected.whyTag ? ` · ${selected.whyTag}` : ""}
              </p>
              <p className="text-sm normal-case tracking-normal whitespace-pre-wrap">
                {selected.text?.trim() || "(no text)"}
              </p>
              {selected.whyReason ? (
                <p className="text-[11px] muted normal-case tracking-normal">
                  why: {selected.whyReason}
                </p>
              ) : null}
              {selected.parentText ? (
                <div className="border border-ink/15 bg-white/50 px-2 py-2">
                  <div className="text-[10px] muted">/PARENT</div>
                  <p className="text-[11px] normal-case tracking-normal mt-1">
                    {selected.parentText}
                  </p>
                </div>
              ) : null}
              <p className="text-[11px] muted normal-case tracking-normal">
                likes {selected.metrics.likeCount ?? 0} · replies {selected.metrics.replyCount ?? 0}{" "}
                · reposts {selected.metrics.repostCount ?? 0}
              </p>
              <p className="text-[11px] muted normal-case tracking-normal">
                on X {formatWhen(selected.createdAtOnX)} · saved {formatWhen(selected.ingestedAt)}
              </p>
              <button type="button" className="ghost-btn" onClick={() => setSelectedId(null)}>
                /CLEAR
              </button>
            </>
          ) : (
            <>
              <div className="text-[10px] muted">/BLENDED PERSONA</div>
              <p className="text-sm normal-case tracking-normal">
                {brief?.summary ?? "No blended brief yet — run observe on /MENTORS."}
              </p>
              {brief?.tweakHints?.length ? (
                <p className="text-[11px] muted normal-case tracking-normal">
                  tweaks: {brief.tweakHints.slice(0, 3).join(" · ")}
                </p>
              ) : null}
              {brief?.updateLog?.[0]?.summaryDelta ? (
                <p className="text-[11px] muted normal-case tracking-normal">
                  last fold: {brief.updateLog[0].summaryDelta}
                </p>
              ) : null}
              <p className="text-[11px] muted normal-case tracking-normal pt-2">
                Click a particle for event detail, or scroll the training lab below.
              </p>
            </>
          )}
        </aside>
      </div>

      <section className="panel p-4 space-y-3">
        <div className="text-[10px] muted">/TRAINING LAB</div>
        <p className="text-xs muted normal-case tracking-normal">
          Full persona inspect — voice, evidence, why-tags, and learning log so you can see what
          it absorbed and what to tweak.
        </p>
        <BlendedPersonaLab brief={brief} eventCount={total} />
      </section>
    </div>
  );
}
