"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

export type ApprovalsMode = "queue" | "approved" | "rejected";

type Cite = {
  id: string;
  externalId: string;
  mentorHandle: string;
  kind: string;
  text: string | null;
  url: string | null;
  hasMedia?: boolean;
};

type Proposal = {
  id: string;
  ownedAccountId: string;
  kind: string;
  draftText: string | null;
  targetExternalId: string | null;
  rationale: string | null;
  confidence: number;
  usedEventIds: string[];
  contextJson: {
    targetUrl?: string;
    targetText?: string;
    targetAuthorHandle?: string;
    opportunityQuery?: string;
    mediaEventId?: string;
    mediaExternalId?: string;
    mediaHandle?: string;
    needsMedia?: boolean;
    humanFeedback?: "approved" | "rejected";
    feedbackNote?: string;
    source?: "home_timeline" | "kb" | "manual";
    publishVia?: "api" | "manual_handoff";
  };
  state: string;
  createdAt: string;
  publishedExternalId?: string | null;
  error?: string | null;
  targetUrl?: string | null;
  publishedUrl?: string | null;
  cites?: Cite[];
};

function xStatusFallback(externalId: string | null | undefined) {
  const id = externalId?.trim();
  if (!id || !/^\d+$/.test(id)) return null;
  return `https://x.com/i/status/${id}`;
}

function formatWhen(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const REJECT_TAGS = [
  "wrong tone",
  "off topic",
  "too generic / AI",
  "wrong target",
  "bad timing",
  "don't engage that",
  "needs media",
  "text-only was fine",
] as const;

const QUEUE_TABS: { mode: ApprovalsMode; href: string; label: string }[] = [
  { mode: "queue", href: "/approvals", label: "/QUEUE" },
  { mode: "approved", href: "/approvals/approved", label: "/APPROVED" },
  { mode: "rejected", href: "/approvals/rejected", label: "/REJECTED" },
];

export function ApprovalsPanel({ mode = "queue" }: { mode?: ApprovalsMode }) {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [proposing, setProposing] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [opportunity, setOpportunity] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectTag, setRejectTag] = useState<string>("");
  const [rejectNote, setRejectNote] = useState("");

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch(
      `/api/brain/mentor-actions?filter=${encodeURIComponent(mode)}&_=${Date.now()}`,
      { cache: "no-store" },
    );
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? "Failed to load queue");
    const rows = (json.proposals ?? []) as Proposal[];
    setProposals(rows);
    setDrafts((prev) => {
      const next = { ...prev };
      for (const p of rows) {
        if (next[p.id] === undefined) next[p.id] = p.draftText ?? "";
      }
      return next;
    });
  }, [mode]);

  useEffect(() => {
    setLoading(true);
    void load()
      .catch((err) => setError(err instanceof Error ? err.message : "Load failed"))
      .finally(() => setLoading(false));
  }, [load]);

  async function propose() {
    setProposing(true);
    setError(null);
    setStatusNote(null);
    try {
      const res = await fetch("/api/brain/mentor-actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          opportunity: opportunity.trim() || undefined,
          maxProposals: 2,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Propose failed");
      const count = Number(json.proposed ?? json.proposalIds?.length ?? 0);
      const feedN = Number(json.feedOpportunityCount ?? 0);
      const homeN = Number(json.homeTimelineCount ?? 0);
      setStatusNote(
        count > 0
          ? `Queued ${count} proposal${count === 1 ? "" : "s"} from ${feedN} feed opps (${homeN} home tweets). Review, /APPROVE or /REJECT, then /POST LIVE.`
          : "Propose returned nothing — check X OAuth / home timeline access, or try a situation note.",
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Propose failed");
    } finally {
      setProposing(false);
    }
  }

  function openReject(id: string) {
    setRejectingId(id);
    setRejectTag("");
    setRejectNote("");
    setError(null);
  }

  function cancelReject() {
    setRejectingId(null);
    setRejectTag("");
    setRejectNote("");
  }

  function buildRejectFeedback() {
    const note = rejectNote.trim();
    const tag = rejectTag.trim();
    if (tag && note) return `${tag}: ${note}`.slice(0, 400);
    return (tag || note).slice(0, 400);
  }

  async function setVerdict(
    id: string,
    state: "approved" | "rejected",
    feedbackNote?: string,
  ) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/brain/mentor-actions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          draftText: drafts[id] ?? undefined,
          state,
          ...(feedbackNote?.trim() ? { feedbackNote: feedbackNote.trim().slice(0, 400) } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? `${state} failed`);
      if (state === "rejected") cancelReject();
      setStatusNote(
        state === "approved"
          ? "Marked APPROVED — moved to /APPROVED. KB learned this was a good proposal."
          : feedbackNote?.trim()
            ? `Marked REJECTED — moved to /REJECTED. Why: ${feedbackNote.trim().slice(0, 80)}`
            : "Marked REJECTED — moved to /REJECTED. KB logged this as a miss.",
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : `${state} failed`);
    } finally {
      setBusyId(null);
    }
  }

  async function saveDraft(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/brain/mentor-actions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draftText: drafts[id] ?? "" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Save failed");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusyId(null);
    }
  }

  function handoffIntentUrl(p: Proposal, draft: string) {
    const targetId = p.targetExternalId?.trim();
    const targetUrl =
      p.targetUrl ||
      p.contextJson?.targetUrl ||
      xStatusFallback(p.targetExternalId) ||
      "";
    if (p.kind === "reply" && targetId) {
      const q = new URLSearchParams({
        in_reply_to: targetId,
        text: draft.slice(0, 280),
      });
      return `https://x.com/intent/tweet?${q.toString()}`;
    }
    if (p.kind === "quote" && targetUrl) {
      const q = new URLSearchParams({
        text: draft.slice(0, 240),
        url: targetUrl,
      });
      return `https://x.com/intent/tweet?${q.toString()}`;
    }
    if (targetUrl) return targetUrl;
    return null;
  }

  async function openOnX(id: string) {
    const item = proposals.find((p) => p.id === id);
    if (!item) return;
    setBusyId(id);
    setError(null);
    try {
      const draft = (drafts[id] ?? item.draftText ?? "").trim();
      await fetch(`/api/brain/mentor-actions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draftText: draft }),
      });
      if (draft && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(draft).catch(() => undefined);
      }
      const intent = handoffIntentUrl(item, draft);
      if (!intent) throw new Error("No target URL to open on X");
      window.open(intent, "_blank", "noopener,noreferrer");
      setStatusNote(
        "Draft copied + X composer opened. Send there, then hit /MARK POSTED here.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Open on X failed");
    } finally {
      setBusyId(null);
    }
  }

  async function markManualPosted(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/brain/mentor-actions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ markManualPosted: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Mark posted failed");
      setStatusNote("Marked posted (manual handoff).");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mark posted failed");
    } finally {
      setBusyId(null);
    }
  }

  async function publish(id: string) {
    const item = proposals.find((p) => p.id === id);
    if (item && (item.kind === "reply" || item.kind === "quote")) {
      const useHandoff = window.confirm(
        "X API usually blocks cold reply/quote. Use /OPEN ON X instead (copy draft + open composer)?\n\nOK = open on X · Cancel = try API /POST LIVE anyway",
      );
      if (useHandoff) {
        await openOnX(id);
        return;
      }
    }
    const ok = window.confirm(
      item?.contextJson?.needsMedia
        ? "Download the KB clip, attach it, and post live to the connected X account?"
        : "Send this live to the connected X account via API?",
    );
    if (!ok) return;
    setBusyId(id);
    setError(null);
    try {
      // Persist draft first if edited
      await fetch(`/api/brain/mentor-actions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draftText: drafts[id] ?? "" }),
      });
      const res = await fetch(`/api/brain/mentor-actions/${id}`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Publish failed");
      setStatusNote(
        json.postId
          ? `Posted live${json.via ? ` (via ${json.via})` : ""}.`
          : "Publish finished.",
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Publish failed");
    } finally {
      setBusyId(null);
    }
  }

  async function backfillEmbeddings() {
    setBackfilling(true);
    setError(null);
    setStatusNote("Embedding KB events in batches…");
    try {
      const res = await fetch("/api/brain/mentor-rag", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ backfill: true, backfillLimit: 80 }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Backfill failed");
      setStatusNote(
        `Embeddings done — scanned ${json.scanned}, embedded ${json.embedded}, failed ${json.failed ?? 0}${
          json.skippedEmpty ? `, empty ${json.skippedEmpty}` : ""
        }. Run again if more remain.`,
      );
    } catch (err) {
      setStatusNote(null);
      setError(err instanceof Error ? err.message : "Backfill failed");
    } finally {
      setBackfilling(false);
    }
  }

  if (loading) {
    return <p className="muted text-xs">Loading action queue…</p>;
  }

  const emptyCopy =
    mode === "approved"
      ? "No approved proposals yet. Approve items from /QUEUE and they land here for /POST LIVE."
      : mode === "rejected"
        ? "No rejected proposals yet. Rejects (with optional why notes) show up here."
        : "The queue stays empty until Clipsey proposes actions — backfill only indexes the KB.";

  return (
    <div className="space-y-4">
      <nav className="flex flex-wrap gap-2 lg:hidden">
        {QUEUE_TABS.map((tab) => (
          <Link
            key={tab.href}
            href={tab.href}
            className="ghost-btn text-[10px]"
            data-active={tab.mode === mode ? "true" : undefined}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      {mode === "queue" ? (
        <section className="panel p-4 space-y-3">
          <div className="text-[10px] muted">/PROPOSE FROM KB</div>
          <p className="text-xs muted normal-case tracking-normal">
            Scans your X home timeline + mentor KB. For reply/quote: /OPEN ON X (draft copied, you
            tap send), then /MARK POSTED. Original posts + reposts can still /POST LIVE via API.
          </p>
          <textarea
            className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-sm normal-case tracking-normal"
            rows={3}
            placeholder="Optional situation — e.g. reply angle, topic in the feed, quote target…"
            value={opportunity}
            onChange={(e) => setOpportunity(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="stamp-btn"
              disabled={proposing || backfilling}
              onClick={() => void propose()}
            >
              {proposing ? "/THINKING…" : "/PROPOSE"}
            </button>
            <button
              type="button"
              className="ghost-btn"
              disabled={proposing || backfilling}
              onClick={() => void backfillEmbeddings()}
            >
              {backfilling ? "/EMBEDDING…" : "/BACKFILL EMBEDDINGS"}
            </button>
            <button type="button" className="ghost-btn" onClick={() => void load()}>
              /REFRESH
            </button>
          </div>
          {statusNote ? (
            <p className="text-[11px] muted normal-case tracking-normal">{statusNote}</p>
          ) : null}
          {error ? (
            <p className="text-[11px] normal-case tracking-normal" data-tone="mark">
              {error}
            </p>
          ) : null}
        </section>
      ) : (
        <section className="panel p-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs muted normal-case tracking-normal">
            {mode === "approved"
              ? "Approved — reply/quote use /OPEN ON X then /MARK POSTED. Posts/reposts can /POST LIVE via API."
              : "Rejected proposals — why notes feed the persona brief for later proposes."}
          </p>
          <button type="button" className="ghost-btn" onClick={() => void load()}>
            /REFRESH
          </button>
          {error ? (
            <p className="w-full text-[11px] normal-case tracking-normal" data-tone="mark">
              {error}
            </p>
          ) : null}
        </section>
      )}

      {!proposals.length ? (
        <section className="panel p-6 space-y-3">
          <p className="text-sm normal-case tracking-normal">{emptyCopy}</p>
          {mode === "queue" ? (
            <button
              type="button"
              className="stamp-btn"
              disabled={proposing || backfilling}
              onClick={() => void propose()}
            >
              {proposing ? "/THINKING…" : "/PROPOSE NOW"}
            </button>
          ) : (
            <Link href="/approvals" className="stamp-btn inline-flex">
              /BACK TO QUEUE
            </Link>
          )}
        </section>
      ) : (
        <ul className="space-y-3">
          {proposals.map((p) => {
            const busy = busyId === p.id;
            const awaiting = p.state === "awaiting_approval";
            const canPost =
              p.state === "approved" || p.state === "failed" || awaiting;
            const actionable =
              mode === "rejected"
                ? false
                : mode === "approved"
                  ? canPost && p.state !== "published"
                  : awaiting;
            const needsMedia = Boolean(p.contextJson?.needsMedia);
            const mediaUrl =
              xStatusFallback(p.contextJson?.mediaExternalId) ||
              p.cites?.find((c) => c.id === p.contextJson?.mediaEventId)?.url ||
              null;
            const citeMatch = p.cites?.find(
              (c) => c.id === p.targetExternalId || c.externalId === p.targetExternalId,
            );
            const targetUrl =
              p.targetUrl ||
              p.contextJson?.targetUrl ||
              citeMatch?.url ||
              xStatusFallback(p.targetExternalId);
            const publishedUrl = p.publishedUrl || xStatusFallback(p.publishedExternalId);
            return (
              <li key={p.id} className="panel p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[10px] muted tracking-[0.12em]">
                    /{p.kind.toUpperCase()} · {p.state.toUpperCase()}
                    {p.contextJson?.source ? ` · ${p.contextJson.source.toUpperCase()}` : ""} · conf{" "}
                    {Math.round((p.confidence ?? 0) * 100)}% · {formatWhen(p.createdAt)}
                  </div>
                  {p.cites?.length || p.usedEventIds?.length ? (
                    <div className="text-[10px] muted">
                      {p.cites?.length ?? p.usedEventIds.length} KB cites
                    </div>
                  ) : null}
                </div>

                {p.rationale ? (
                  <p className="text-xs muted normal-case tracking-normal">{p.rationale}</p>
                ) : null}

                {p.state === "rejected" && p.contextJson?.feedbackNote ? (
                  <p className="text-xs normal-case tracking-normal">
                    <span className="muted">/REJECT WHY · </span>
                    {p.contextJson.feedbackNote}
                  </p>
                ) : null}

                {needsMedia ? (
                  <div className="border border-ink/20 bg-white/50 px-2 py-2 text-xs normal-case tracking-normal space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[10px] muted">/MEDIA ATTACH</div>
                      {mediaUrl ? (
                        <a
                          href={mediaUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[10px] underline"
                        >
                          /VIEW SOURCE CLIP
                        </a>
                      ) : null}
                    </div>
                    <p>
                      On /POST LIVE, Clipsey downloads this KB clip and attaches it to the tweet
                      {p.contextJson?.mediaHandle
                        ? ` (from @${p.contextJson.mediaHandle.replace(/^@/, "")})`
                        : ""}
                      .
                    </p>
                  </div>
                ) : p.kind === "post" ? (
                  <p className="text-[11px] muted normal-case tracking-normal">
                    Text-only post (no media attach).
                  </p>
                ) : null}

                {p.contextJson?.targetAuthorHandle || p.contextJson?.targetText || targetUrl ? (
                  <div className="border border-ink/15 bg-white/40 px-2 py-2 text-xs normal-case tracking-normal space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[10px] muted">
                        /TARGET
                        {p.contextJson?.source === "home_timeline"
                          ? " · HOME FEED"
                          : p.contextJson?.source === "kb"
                            ? " · KB"
                            : ""}
                      </div>
                      {targetUrl ? (
                        <a
                          href={targetUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[10px] underline"
                        >
                          /VIEW ON X
                        </a>
                      ) : null}
                    </div>
                    {p.contextJson?.targetAuthorHandle ? (
                      <p>@{p.contextJson.targetAuthorHandle.replace(/^@/, "")}</p>
                    ) : citeMatch ? (
                      <p>@{citeMatch.mentorHandle.replace(/^@/, "")}</p>
                    ) : null}
                    {p.contextJson?.targetText || citeMatch?.text ? (
                      <p>{p.contextJson?.targetText || citeMatch?.text}</p>
                    ) : null}
                  </div>
                ) : null}

                {p.cites?.length ? (
                  <div className="border border-ink/15 bg-white/30 px-2 py-2 space-y-2">
                    <div className="text-[10px] muted">/KB SOURCES</div>
                    <ul className="space-y-1.5">
                      {p.cites.slice(0, 6).map((c) => (
                        <li
                          key={c.id}
                          className="flex flex-wrap items-start justify-between gap-2 text-[11px] normal-case tracking-normal"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="muted">
                              @{c.mentorHandle.replace(/^@/, "")} · {c.kind}
                              {c.hasMedia ? " · media" : ""}
                            </span>
                            {c.text ? (
                              <span className="block truncate">
                                {c.text.slice(0, 120)}
                                {c.text.length > 120 ? "…" : ""}
                              </span>
                            ) : null}
                          </span>
                          {c.url ? (
                            <a
                              href={c.url}
                              target="_blank"
                              rel="noreferrer"
                              className="shrink-0 underline"
                            >
                              /VIEW
                            </a>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {actionable ? (
                  <textarea
                    className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-sm normal-case tracking-normal"
                    rows={3}
                    value={drafts[p.id] ?? ""}
                    onChange={(e) =>
                      setDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))
                    }
                    disabled={busy || p.kind === "repost"}
                  />
                ) : (
                  <p className="text-sm normal-case tracking-normal whitespace-pre-wrap">
                    {p.draftText || "(no text)"}
                  </p>
                )}

                {p.error ? (
                  <p className="text-[11px] normal-case tracking-normal" data-tone="mark">
                    {p.error}
                    {(p.kind === "reply" || p.kind === "quote") &&
                    /403|only reply to or quote/i.test(p.error)
                      ? " — use /OPEN ON X instead, then /MARK POSTED."
                      : ""}
                  </p>
                ) : null}
                {p.publishedExternalId ? (
                  <p className="text-[11px] muted normal-case tracking-normal">
                    published{" "}
                    {publishedUrl ? (
                      <a href={publishedUrl} target="_blank" rel="noreferrer" className="underline">
                        /VIEW ON X
                      </a>
                    ) : (
                      <>id {p.publishedExternalId}</>
                    )}
                  </p>
                ) : null}

                {actionable ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="ghost-btn"
                        disabled={busy}
                        onClick={() => void saveDraft(p.id)}
                      >
                        /SAVE DRAFT
                      </button>
                      {awaiting ? (
                        <>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy || rejectingId === p.id}
                            onClick={() => void setVerdict(p.id, "approved")}
                          >
                            /APPROVE
                          </button>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy}
                            onClick={() =>
                              rejectingId === p.id ? cancelReject() : openReject(p.id)
                            }
                          >
                            {rejectingId === p.id ? "/CANCEL REJECT" : "/REJECT"}
                          </button>
                        </>
                      ) : (
                        <span className="text-[10px] muted self-center">APPROVED</span>
                      )}
                      {p.kind === "reply" || p.kind === "quote" ? (
                        <>
                          <button
                            type="button"
                            className="stamp-btn"
                            disabled={busy || rejectingId === p.id}
                            onClick={() => void openOnX(p.id)}
                          >
                            /OPEN ON X
                          </button>
                          {!awaiting ? (
                            <button
                              type="button"
                              className="ghost-btn"
                              disabled={busy || rejectingId === p.id}
                              onClick={() => void markManualPosted(p.id)}
                            >
                              /MARK POSTED
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy || rejectingId === p.id}
                            onClick={() => void publish(p.id)}
                          >
                            /TRY API
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="stamp-btn"
                          disabled={busy || rejectingId === p.id}
                          onClick={() => void publish(p.id)}
                        >
                          {busy ? "/SENDING…" : needsMedia ? "/POST LIVE + MEDIA" : "/POST LIVE"}
                        </button>
                      )}
                    </div>

                    {awaiting && rejectingId === p.id ? (
                      <div className="border border-ink/20 bg-white/50 px-2 py-2 space-y-2">
                        <div className="text-[10px] muted">/WHY REJECT — teaches the persona brief</div>
                        <div className="flex flex-wrap gap-1.5">
                          {REJECT_TAGS.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              className={`text-[10px] px-2 py-1 border ${
                                rejectTag === tag
                                  ? "border-ink bg-ink text-paper"
                                  : "border-ink/25 bg-white/70"
                              }`}
                              disabled={busy}
                              onClick={() => setRejectTag((cur) => (cur === tag ? "" : tag))}
                            >
                              {tag}
                            </button>
                          ))}
                        </div>
                        <textarea
                          className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-sm normal-case tracking-normal"
                          rows={2}
                          placeholder="Optional detail — e.g. too salesy, wrong account to reply to…"
                          value={rejectNote}
                          disabled={busy}
                          onChange={(e) => setRejectNote(e.target.value)}
                        />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="stamp-btn"
                            disabled={busy}
                            onClick={() =>
                              void setVerdict(p.id, "rejected", buildRejectFeedback())
                            }
                          >
                            {busy ? "/SAVING…" : "/CONFIRM REJECT"}
                          </button>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy}
                            onClick={cancelReject}
                          >
                            /CANCEL
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
