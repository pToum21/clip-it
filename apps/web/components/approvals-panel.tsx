"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

export type ApprovalsMode = "queue" | "approved" | "rejected" | "needs_work";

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
    humanFeedback?: "approved" | "rejected" | "needs_work";
    feedbackNote?: string;
    feedbackGood?: string;
    feedbackGap?: string;
    source?: "home_timeline" | "kb" | "manual" | "streamscharts" | "twitch" | "kick";
    mediaSourceUrl?: string;
    clipId?: string;
    clipTitle?: string;
    clipChannel?: string;
    clipViews?: number;
    clipDurationSeconds?: number;
    clipRank?: number;
    streamschartsUrl?: string;
    publishVia?: "api" | "browser" | "manual_handoff";
    factCheck?: string;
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

const APPROVE_TAGS = [
  "good tone",
  "on brand",
  "funny",
  "right target",
  "good timing",
  "sounds human",
  "good clip pick",
  "strong hook",
] as const;

const QUEUE_TABS: { mode: ApprovalsMode; href: string; label: string }[] = [
  { mode: "queue", href: "/approvals", label: "/QUEUE" },
  { mode: "approved", href: "/approvals/approved", label: "/APPROVED" },
  { mode: "rejected", href: "/approvals/rejected", label: "/REJECTED" },
  { mode: "needs_work", href: "/approvals/needs-work", label: "/NEEDS WORK" },
];

export function ApprovalsPanel({ mode = "queue" }: { mode?: ApprovalsMode }) {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [proposing, setProposing] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [livePostUrl, setLivePostUrl] = useState<string | null>(null);
  const [opportunity, setOpportunity] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectTags, setRejectTags] = useState<string[]>([]);
  const [rejectNote, setRejectNote] = useState("");
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [approveTags, setApproveTags] = useState<string[]>([]);
  const [approveNote, setApproveNote] = useState("");
  const [needsWorkId, setNeedsWorkId] = useState<string | null>(null);
  const [needsWorkGood, setNeedsWorkGood] = useState("");
  const [needsWorkGap, setNeedsWorkGap] = useState("");
  const [showQueueHelp, setShowQueueHelp] = useState(false);
  const [publishProgress, setPublishProgress] = useState<{
    id: string;
    label: string;
    /** 0–100 indeterminate animates via CSS when under 100 */
    pct: number;
  } | null>(null);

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
      const clipErr =
        typeof json.originalClipError === "string" && json.originalClipError
          ? ` Clip source: ${json.originalClipError}`
          : "";
      setStatusNote(
        count > 0
          ? `Queued ${count} proposal${count === 1 ? "" : "s"} from ${feedN} feed opps (${homeN} home tweets), plus KB text/clip originals.${clipErr} Review, /APPROVE, /NEEDS WORK, or /REJECT, then /POST LIVE.`
          : `Propose returned nothing — check X OAuth / home timeline access, or try a situation note.${clipErr}`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Propose failed");
    } finally {
      setProposing(false);
    }
  }

  function clearVerdictPanels() {
    setRejectingId(null);
    setRejectTags([]);
    setRejectNote("");
    setApprovingId(null);
    setApproveTags([]);
    setApproveNote("");
    setNeedsWorkId(null);
    setNeedsWorkGood("");
    setNeedsWorkGap("");
  }

  function openReject(id: string) {
    clearVerdictPanels();
    setRejectingId(id);
    setError(null);
  }

  function cancelReject() {
    setRejectingId(null);
    setRejectTags([]);
    setRejectNote("");
  }

  function openApprove(id: string) {
    clearVerdictPanels();
    setApprovingId(id);
    setError(null);
  }

  function cancelApprove() {
    setApprovingId(null);
    setApproveTags([]);
    setApproveNote("");
  }

  function openNeedsWork(id: string) {
    clearVerdictPanels();
    setNeedsWorkId(id);
    setError(null);
  }

  function cancelNeedsWork() {
    setNeedsWorkId(null);
    setNeedsWorkGood("");
    setNeedsWorkGap("");
  }

  function buildNeedsWorkFeedback() {
    const good = needsWorkGood.trim();
    const gap = needsWorkGap.trim();
    if (!good || !gap) return null;
    return { good, gap };
  }

  function toggleTag(tags: string[], tag: string) {
    return tags.includes(tag) ? tags.filter((item) => item !== tag) : [...tags, tag];
  }

  function buildFeedback(tags: string[], note: string) {
    const cleanNote = note.trim();
    const cleanTags = tags.map((tag) => tag.trim()).filter(Boolean).join(", ");
    if (cleanTags && cleanNote) return `${cleanTags}: ${cleanNote}`.slice(0, 400);
    return (cleanTags || cleanNote).slice(0, 400);
  }

  function buildRejectFeedback() {
    return buildFeedback(rejectTags, rejectNote);
  }

  function buildApproveFeedback() {
    return buildFeedback(approveTags, approveNote);
  }

  async function setVerdict(
    id: string,
    state: "approved" | "rejected" | "needs_work",
    feedbackNote?: string,
    needsWork?: { good: string; gap: string },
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
          ...(needsWork
            ? {
                feedbackGood: needsWork.good.slice(0, 240),
                feedbackGap: needsWork.gap.slice(0, 240),
              }
            : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? `${state} failed`);
      if (state === "rejected") cancelReject();
      if (state === "approved") cancelApprove();
      if (state === "needs_work") cancelNeedsWork();
      setStatusNote(
        state === "approved"
          ? feedbackNote?.trim()
            ? `Marked APPROVED — moved to /APPROVED. Why: ${feedbackNote.trim().slice(0, 80)}`
            : "Marked APPROVED — moved to /APPROVED. KB learned this was a good proposal."
          : state === "needs_work"
            ? `Marked NEEDS WORK — moved to /NEEDS WORK. KB learned what was good and what missed.`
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

  async function markAsPosted(id: string) {
    const pasted =
      window.prompt(
        "Optional: paste the live X URL (or status id). Leave blank to just clear PUBLISHING.",
      ) ?? "";
    setBusyId(id);
    setError(null);
    setPublishProgress(null);
    try {
      const res = await fetch(`/api/brain/mentor-actions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          markManualPosted: true,
          publishedUrlOrId: pasted.trim() || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Mark posted failed");
      setStatusNote("Marked as posted — cleared stuck PUBLISHING / matched X.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mark posted failed");
    } finally {
      setBusyId(null);
    }
  }

  async function unlockPublishing(id: string) {
    setBusyId(id);
    setError(null);
    setPublishProgress(null);
    try {
      const res = await fetch(`/api/brain/mentor-actions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ unlockPublishing: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Unlock failed");
      setStatusNote("Unlocked — back to APPROVED so you can /POST LIVE again.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unlock failed");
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

  async function publish(id: string) {
    const item = proposals.find((p) => p.id === id);
    const needsMedia = Boolean(item?.contextJson?.needsMedia);
    const kindHint =
      item?.kind === "quote"
        ? "Quote posts via logged-in browser session on the worker (X API blocks quotes)."
        : item?.kind === "reply"
          ? "Reply via X API when summoned; otherwise browser session on the worker."
          : "Send this live to the connected X account via X API?";
    const ok = window.confirm(
      needsMedia
        ? item?.contextJson?.source === "twitch" ||
          item?.contextJson?.source === "kick" ||
          item?.contextJson?.source === "streamscharts"
          ? "Download this stream clip, attach it, and post live to the connected X account? (Uses X API credits.)"
          : "Download the KB clip, attach it, and post live to the connected X account? (Uses X API credits.)"
        : kindHint,
    );
    if (!ok) return;
    setBusyId(id);
    setError(null);
    setStatusNote(null);
    setLivePostUrl(null);
    setPublishProgress({
      id,
      label: needsMedia ? "Saving draft…" : "Saving draft…",
      pct: 8,
    });
    try {
      await fetch(`/api/brain/mentor-actions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draftText: drafts[id] ?? "" }),
      });

      const stages =
        item?.kind === "quote"
          ? [
              { label: "Loading target on X…", pct: 25 },
              { label: "Opening quote composer…", pct: 45 },
              { label: "Still working on worker browser…", pct: 65 },
              { label: "Posting + confirming CreateTweet…", pct: 85 },
            ]
          : item?.kind === "reply"
            ? [
                { label: "Sending to worker…", pct: 30 },
                { label: "Posting reply…", pct: 70 },
                { label: "Confirming CreateTweet…", pct: 88 },
              ]
            : needsMedia
              ? [
                  {
                    label:
                      item?.contextJson?.source === "twitch" ||
                      item?.contextJson?.source === "kick" ||
                      item?.contextJson?.source === "streamscharts"
                        ? "Downloading stream clip…"
                        : "Downloading KB clip…",
                    pct: 25,
                  },
                  { label: "Uploading media to X…", pct: 55 },
                  { label: "Creating post via X API…", pct: 80 },
                ]
              : [
                  { label: "Sending to worker…", pct: 35 },
                  { label: "Posting via X API…", pct: 75 },
                ];

      let stageIdx = 0;
      setPublishProgress({ id, label: stages[0]!.label, pct: stages[0]!.pct });
      const tick = window.setInterval(() => {
        stageIdx = Math.min(stageIdx + 1, stages.length - 1);
        const s = stages[stageIdx]!;
        setPublishProgress((prev) =>
          prev?.id === id && prev.pct < 100 ? { id, label: s.label, pct: s.pct } : prev,
        );
      }, needsMedia || item?.kind === "quote" ? 8000 : 2500);

      // Poll DB while POST is in flight — CreateTweet marks published before HTTP returns.
      let sawLiveUrl: string | null = null;
      const applyLiveRow = (row: Proposal) => {
        setProposals((prev) => prev.map((p) => (p.id === id ? { ...p, ...row } : p)));
        const url = row.publishedUrl || xStatusFallback(row.publishedExternalId);
        if (row.state === "published") {
          setPublishProgress({
            id,
            label: url ? "Live on X." : "Posted.",
            pct: 100,
          });
          if (url) {
            sawLiveUrl = url;
            setLivePostUrl(url);
            setStatusNote("Post is live.");
          } else {
            setStatusNote("Posted — waiting for status link…");
          }
        }
        return url;
      };

      const poll = window.setInterval(() => {
        void (async () => {
          try {
            const res = await fetch(
              `/api/brain/mentor-actions?filter=approved&_=${Date.now()}`,
              { cache: "no-store" },
            );
            const json = await res.json().catch(() => ({}));
            const row = ((json.proposals ?? []) as Proposal[]).find((p) => p.id === id);
            if (row) applyLiveRow(row);
          } catch {
            // ignore poll blips
          }
        })();
      }, 1500);

      try {
        const res = await fetch(`/api/brain/mentor-actions/${id}`, { method: "POST" });
        const json = (await res.json().catch(() => ({}))) as {
          error?: string;
          via?: string;
          postId?: string | null;
          publishedUrl?: string | null;
        };
        if (!res.ok) throw new Error(json.error ?? "Publish failed");
        const url =
          json.publishedUrl || xStatusFallback(json.postId) || sawLiveUrl;
        if (url) sawLiveUrl = url;
        setPublishProgress({ id, label: url ? "Live on X." : "Posted.", pct: 100 });
        if (url) setLivePostUrl(url);
        setStatusNote(
          url
            ? "Post is live."
            : `Posted live${json.via ? ` (via ${json.via})` : ""}${
                json.postId ? ` · id ${json.postId}` : ""
              }.`,
        );
        setProposals((prev) =>
          prev.map((p) =>
            p.id === id
              ? {
                  ...p,
                  state: "published",
                  publishedExternalId: json.postId ?? p.publishedExternalId,
                  publishedUrl: url ?? p.publishedUrl,
                  error: null,
                }
              : p,
          ),
        );
        await load();
      } finally {
        window.clearInterval(tick);
        window.clearInterval(poll);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Publish failed";
      // HTTP may time out after CreateTweet already wrote published + url.
      try {
        const res = await fetch(
          `/api/brain/mentor-actions?filter=approved&_=${Date.now()}`,
          { cache: "no-store" },
        );
        const json = await res.json().catch(() => ({}));
        const row = ((json.proposals ?? []) as Proposal[]).find((p) => p.id === id);
        const url = row?.publishedUrl || xStatusFallback(row?.publishedExternalId) || null;
        if (row?.state === "published") {
          if (url) setLivePostUrl(url);
          setStatusNote(url ? "Post is live (worker response lagged)." : "Posted.");
          setError(null);
          setProposals((prev) => prev.map((p) => (p.id === id ? { ...p, ...row } : p)));
        } else {
          setError(message);
          setStatusNote(null);
        }
      } catch {
        setError(message);
        setStatusNote(null);
      }
      await load().catch(() => undefined);
    } finally {
      setBusyId(null);
      window.setTimeout(() => {
        setPublishProgress((prev) => (prev?.id === id ? null : prev));
      }, 1200);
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
        : mode === "needs_work"
          ? "No needs-work proposals yet. Use /NEEDS WORK on a draft that was close, and explain what was good and what missed."
          : "No drafts yet. Hit /PROPOSE above to generate feed drafts plus a KB text post and a clip post.";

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
          <div className="flex items-center justify-between gap-2">
            <div className="text-[10px] muted">/MAKE DRAFTS</div>
            <button
              type="button"
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center border border-ink/40 text-[10px] leading-none muted hover:bg-ink hover:text-paper"
              aria-expanded={showQueueHelp}
              aria-label={showQueueHelp ? "Hide queue help" : "Show queue help"}
              title="How this box works"
              onClick={() => setShowQueueHelp((v) => !v)}
            >
              i
            </button>
          </div>
          {showQueueHelp ? (
            <div className="border border-ink/20 bg-white/60 px-3 py-2 space-y-2 text-[11px] muted normal-case tracking-normal">
              <p className="text-ink/90">
                <span className="tracking-[0.12em]">ORDER</span> — 1) /PROPOSE → 2) /APPROVE,
                /NEEDS WORK, or /REJECT each draft → 3) open /APPROVED → 4) /POST LIVE.
                Nothing goes to X until step 4. /NEEDS WORK keeps a close draft out of posting and
                teaches Clipsey what worked and what missed.
              </p>
              <ul className="space-y-1.5 list-none pl-0">
                <li>
                  <span className="text-ink">/PROPOSE</span> — reads your home feed + mentor KB,
                  web-searches the people and claims in those sources, and adds unused draft
                  replies/quotes, a KB text post, and a top English Twitch or Kick clip post.
                  Fact-check notes are a caution for the writer. They do not choose the joke.
                  Already proposed tweets are skipped. Does not publish.
                </li>
                <li>
                  <span className="text-ink">/REFRESH LIST</span> — reloads this page’s drafts from
                  the database. No AI, no posting.
                </li>
                <li>
                  <span className="text-ink">/REINDEX KB</span> — maintenance only. Rebuilds search
                  embeddings so proposals match your mentors better. Skip unless drafts feel off or
                  you just added a lot of KB.
                </li>
              </ul>
              <p>
                Optional hint box steers the angle (e.g. “more quotes”). Leave blank for the default
                mix.
              </p>
            </div>
          ) : (
            <p className="text-xs muted normal-case tracking-normal">
              Draft replies/quotes from the feed, plus KB text posts and top English Twitch or Kick clips. Nothing posts until you approve and /POST LIVE on
              /APPROVED. /NEEDS WORK is for close drafts that still need a rewrite. Tap <span className="text-ink">i</span> for the step-by-step.
            </p>
          )}
          <textarea
            className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-sm normal-case tracking-normal"
            rows={3}
            placeholder="Optional hint — e.g. lean into quotes, reply to gaming posts…"
            value={opportunity}
            onChange={(e) => setOpportunity(e.target.value)}
          />
          <div className="flex flex-wrap gap-2 items-center">
            <button
              type="button"
              className="stamp-btn"
              disabled={proposing || backfilling}
              onClick={() => void propose()}
              title="Scan feed + KB and queue new draft actions"
            >
              {proposing ? "/THINKING…" : "/PROPOSE"}
            </button>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => void load()}
              title="Reload this list from the database"
            >
              /REFRESH LIST
            </button>
            <button
              type="button"
              className="ghost-btn text-[10px]"
              disabled={proposing || backfilling}
              onClick={() => void backfillEmbeddings()}
              title="Maintenance only: re-index KB vectors for better RAG. Does not create proposals."
            >
              {backfilling ? "/EMBEDDING…" : "/REINDEX KB"}
            </button>
          </div>
          {livePostUrl ? (
            <p className="text-[11px] normal-case tracking-normal">
              <a href={livePostUrl} target="_blank" rel="noreferrer" className="underline">
                /VIEW LIVE ON X
              </a>
            </p>
          ) : null}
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
              ? "Approved — /POST LIVE (API for posts/reposts; browser session for quotes + cold replies)."
              : mode === "needs_work"
                ? "Needs work — what was good and what missed both feed the persona brief."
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
          {mode === "queue" ? null : (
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
            const publishing = p.state === "publishing";
            const canPost =
              p.state === "approved" ||
              p.state === "failed" ||
              publishing ||
              awaiting;
            const actionable =
              mode === "rejected" || mode === "needs_work"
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

                {(p.contextJson?.feedbackNote ||
                  p.contextJson?.feedbackGood ||
                  p.contextJson?.feedbackGap) &&
                (p.state === "rejected" ||
                  p.state === "needs_work" ||
                  p.state === "approved" ||
                  p.state === "published" ||
                  p.state === "publishing" ||
                  p.state === "failed") ? (
                  <p className="text-xs normal-case tracking-normal">
                    <span className="muted">
                      {p.state === "rejected"
                        ? "/REJECT WHY · "
                        : p.state === "needs_work"
                          ? "/NEEDS WORK · "
                          : "/APPROVE WHY · "}
                    </span>
                    {p.state === "needs_work" &&
                    (p.contextJson.feedbackGood || p.contextJson.feedbackGap)
                      ? `Good: ${p.contextJson.feedbackGood || "—"}. Not good enough: ${
                          p.contextJson.feedbackGap || "—"
                        }`
                      : p.contextJson.feedbackNote}
                  </p>
                ) : null}

                {needsMedia ? (
                  <div className="border border-ink/20 bg-white/50 px-2 py-2 text-xs normal-case tracking-normal space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[10px] muted">
                        {p.contextJson?.source === "twitch" ||
                        p.contextJson?.source === "kick" ||
                        p.contextJson?.source === "streamscharts"
                          ? "/STREAM CLIP"
                          : "/MEDIA ATTACH"}
                      </div>
                      {(p.contextJson?.mediaSourceUrl || mediaUrl) ? (
                        <a
                          href={p.contextJson?.mediaSourceUrl || mediaUrl || "#"}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[10px] underline"
                        >
                          /VIEW SOURCE CLIP
                        </a>
                      ) : null}
                    </div>
                    {p.contextJson?.source === "twitch" ||
                    p.contextJson?.source === "kick" ||
                    p.contextJson?.source === "streamscharts" ? (
                      <p>
                        {p.contextJson.clipChannel ? `${p.contextJson.clipChannel} · ` : ""}
                        {p.contextJson.clipTitle ||
                          (p.contextJson.source === "kick" ? "Top Kick clip" : "Top Twitch clip")}
                        {typeof p.contextJson.clipViews === "number"
                          ? ` · ${p.contextJson.clipViews.toLocaleString()} views`
                          : ""}
                        {typeof p.contextJson.clipRank === "number"
                          ? ` · #${p.contextJson.clipRank} this week`
                          : ""}
                        . On /POST LIVE, Clipsey downloads this clip and posts it with the caption
                        above.
                      </p>
                    ) : (
                      <p>
                        On /POST LIVE, Clipsey downloads this KB clip and attaches it to the tweet
                        {p.contextJson?.mediaHandle
                          ? ` (from @${p.contextJson.mediaHandle.replace(/^@/, "")})`
                          : ""}
                        .
                      </p>
                    )}
                  </div>
                ) : p.kind === "post" ? (
                  <p className="text-[11px] muted normal-case tracking-normal">
                    Text-only post from the KB voice (no media attach).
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
                    {p.contextJson?.factCheck ? (
                      <p className="muted">/FACT CHECK · {p.contextJson.factCheck}</p>
                    ) : null}
                  </div>
                ) : null}

                {p.contextJson?.factCheck &&
                !(p.contextJson?.targetAuthorHandle || p.contextJson?.targetText || targetUrl) ? (
                  <p className="text-xs muted normal-case tracking-normal">
                    /FACT CHECK · {p.contextJson.factCheck}
                  </p>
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

                {p.error && publishProgress?.id !== p.id ? (
                  <p className="text-[11px] normal-case tracking-normal" data-tone="mark">
                    {p.error}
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
                            disabled={busy || rejectingId === p.id || needsWorkId === p.id}
                            onClick={() =>
                              approvingId === p.id ? cancelApprove() : openApprove(p.id)
                            }
                          >
                            {approvingId === p.id ? "/CANCEL APPROVE" : "/APPROVE"}
                          </button>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy || approvingId === p.id || rejectingId === p.id}
                            onClick={() =>
                              needsWorkId === p.id ? cancelNeedsWork() : openNeedsWork(p.id)
                            }
                          >
                            {needsWorkId === p.id ? "/CANCEL NEEDS WORK" : "/NEEDS WORK"}
                          </button>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy || approvingId === p.id || needsWorkId === p.id}
                            onClick={() =>
                              rejectingId === p.id ? cancelReject() : openReject(p.id)
                            }
                          >
                            {rejectingId === p.id ? "/CANCEL REJECT" : "/REJECT"}
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="text-[10px] muted self-center">
                            {publishing
                              ? "PUBLISHING"
                              : p.state === "failed"
                                ? "FAILED"
                                : "APPROVED"}
                          </span>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy || Boolean(publishProgress) || approvingId === p.id}
                            onClick={() =>
                              rejectingId === p.id ? cancelReject() : openReject(p.id)
                            }
                          >
                            {rejectingId === p.id ? "/CANCEL" : "/MOVE TO REJECTED"}
                          </button>
                          {publishing ? (
                            <>
                              <button
                                type="button"
                                className="ghost-btn"
                                disabled={busy || Boolean(publishProgress)}
                                title="Post never landed on X — reset to APPROVED and retry"
                                onClick={() => void unlockPublishing(p.id)}
                              >
                                /UNLOCK
                              </button>
                              <button
                                type="button"
                                className="ghost-btn"
                                disabled={busy || Boolean(publishProgress)}
                                title="Use only when the post already landed on X"
                                onClick={() => void markAsPosted(p.id)}
                              >
                                /MARK AS POSTED
                              </button>
                            </>
                          ) : p.state === "failed" ? (
                            <button
                              type="button"
                              className="ghost-btn"
                              disabled={busy || Boolean(publishProgress)}
                              title="Use when the post already landed on X but Clipsey stayed failed"
                              onClick={() => void markAsPosted(p.id)}
                            >
                              /MARK AS POSTED
                            </button>
                          ) : null}
                        </>
                      )}
                      <button
                        type="button"
                        className="stamp-btn"
                        disabled={
                          busy ||
                          rejectingId === p.id ||
                          approvingId === p.id ||
                          needsWorkId === p.id ||
                          publishing
                        }
                        onClick={() => void publish(p.id)}
                      >
                        {busy
                          ? "/SENDING…"
                          : publishing
                            ? "/PUBLISHING…"
                            : needsMedia
                              ? "/POST LIVE + MEDIA"
                              : "/POST LIVE"}
                      </button>
                    </div>

                    {publishProgress?.id === p.id ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[10px] muted normal-case tracking-normal">
                          <span>{publishProgress.label}</span>
                          <span>{Math.min(100, Math.round(publishProgress.pct))}%</span>
                        </div>
                        <div className="h-1.5 w-full border border-ink/25 bg-white/50 overflow-hidden">
                          <div
                            className="h-full bg-ink transition-[width] duration-500 ease-out"
                            style={{
                              width: `${Math.min(100, Math.max(6, publishProgress.pct))}%`,
                            }}
                          />
                        </div>
                      </div>
                    ) : null}

                    {approvingId === p.id ? (
                      <div className="border border-ink/20 bg-white/50 px-2 py-2 space-y-2">
                        <div className="text-[10px] muted">
                          /WHY APPROVE — teaches the persona brief
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {APPROVE_TAGS.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              className={`text-[10px] px-2 py-1 border ${
                                approveTags.includes(tag)
                                  ? "border-ink bg-ink text-paper"
                                  : "border-ink/25 bg-white/70"
                              }`}
                              disabled={busy}
                              aria-pressed={approveTags.includes(tag)}
                              onClick={() => setApproveTags((cur) => toggleTag(cur, tag))}
                            >
                              {tag}
                            </button>
                          ))}
                        </div>
                        <textarea
                          className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-sm normal-case tracking-normal"
                          rows={2}
                          placeholder="Optional detail — e.g. sounded like us, good clip reaction…"
                          value={approveNote}
                          disabled={busy}
                          onChange={(e) => setApproveNote(e.target.value)}
                        />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="stamp-btn"
                            disabled={busy}
                            onClick={() =>
                              void setVerdict(p.id, "approved", buildApproveFeedback())
                            }
                          >
                            {busy ? "/SAVING…" : "/CONFIRM APPROVE"}
                          </button>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy}
                            onClick={cancelApprove}
                          >
                            /CANCEL
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {needsWorkId === p.id ? (
                      <div className="border border-ink/20 bg-white/50 px-2 py-2 space-y-2">
                        <div className="text-[10px] muted">
                          /WHY NEEDS WORK — teaches what was good and what missed
                        </div>
                        <textarea
                          className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-sm normal-case tracking-normal"
                          rows={2}
                          placeholder="What was good — e.g. the joke landed, named the streamer…"
                          value={needsWorkGood}
                          disabled={busy}
                          onChange={(e) => setNeedsWorkGood(e.target.value)}
                        />
                        <textarea
                          className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-sm normal-case tracking-normal"
                          rows={2}
                          placeholder="Why it wasn't good enough — e.g. too long, missed the hook…"
                          value={needsWorkGap}
                          disabled={busy}
                          onChange={(e) => setNeedsWorkGap(e.target.value)}
                        />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="stamp-btn"
                            disabled={busy || !buildNeedsWorkFeedback()}
                            onClick={() => {
                              const feedback = buildNeedsWorkFeedback();
                              if (!feedback) {
                                setError("Say what was good and why it wasn't good enough.");
                                return;
                              }
                              void setVerdict(p.id, "needs_work", undefined, feedback);
                            }}
                          >
                            {busy ? "/SAVING…" : "/CONFIRM NEEDS WORK"}
                          </button>
                          <button
                            type="button"
                            className="ghost-btn"
                            disabled={busy}
                            onClick={cancelNeedsWork}
                          >
                            /CANCEL
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {rejectingId === p.id ? (
                      <div className="border border-ink/20 bg-white/50 px-2 py-2 space-y-2">
                        <div className="text-[10px] muted">
                          {mode === "approved"
                            ? "/WHY MOVE TO REJECTED — teaches the persona brief"
                            : "/WHY REJECT — teaches the persona brief"}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {REJECT_TAGS.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              className={`text-[10px] px-2 py-1 border ${
                                rejectTags.includes(tag)
                                  ? "border-ink bg-ink text-paper"
                                  : "border-ink/25 bg-white/70"
                              }`}
                              disabled={busy}
                              aria-pressed={rejectTags.includes(tag)}
                              onClick={() => setRejectTags((cur) => toggleTag(cur, tag))}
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
                            {busy
                              ? "/SAVING…"
                              : mode === "approved"
                                ? "/CONFIRM MOVE"
                                : "/CONFIRM REJECT"}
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
