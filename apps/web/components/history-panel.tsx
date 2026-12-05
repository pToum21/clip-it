"use client";

import { useEffect, useMemo, useState } from "react";
import { engagementLabel, ownedPerformanceLabel } from "@/lib/format";
import { SketchArt } from "@/components/sketch-art";

type JobRow = {
  job: {
    id: string;
    state: string;
    payload: {
      title?: string;
      caption?: string;
      previewUrl?: string;
      sourceUrl?: string;
      publishedExternalId?: string;
      publishError?: string;
      durationSeconds?: number;
      rankScore?: number;
      llm?: { captionGenerated?: boolean; captionEdited?: boolean; reason?: string };
      rankWhy?: string;
      rejectReason?: string;
      suggestPost?: { confidence: number; reason: string; at: string };
      outcomeLabel?: "winner" | "meh" | "dud";
      engagement?: {
        viewCount?: number;
        likeCount?: number;
        commentCount?: number;
        channelFollowerCount?: number;
      };
      ownedPerformance?: {
        viewCount?: number;
        likeCount?: number;
        commentCount?: number;
        replyCount?: number;
        impressionCount?: number;
        fetchedAt?: string;
      };
    };
    createdAt: string;
    updatedAt: string;
  };
  owned: { handle: string; platform: string; oauthConnected?: boolean } | null;
  source: { handle: string; platform: string } | null;
};

type Tab = "approved" | "rejected" | "all";

function looksLikeOriginal(caption: string | undefined, title: string | undefined) {
  if (!caption || !title) return false;
  const a = caption.trim().toLowerCase();
  const b = title.trim().toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  return a.includes(b) || b.includes(a);
}

export function HistoryPanel() {
  const [rows, setRows] = useState<JobRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("approved");
  const [postingId, setPostingId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [regenId, setRegenId] = useState<string | null>(null);
  const [unlockId, setUnlockId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  async function load() {
    setError(null);
    try {
      const res = await fetch("/api/jobs?states=published,rejected,publishing&limit=200");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load history");
      const next = (data.jobs ?? []) as JobRow[];
      setRows(next);
      setDrafts((prev) => {
        const merged = { ...prev };
        for (const row of next) {
          if (merged[row.job.id] === undefined) {
            merged[row.job.id] = row.job.payload.caption ?? row.job.payload.title ?? "";
          }
        }
        return merged;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const counts = useMemo(() => {
    const approved = rows.filter(
      (r) => r.job.state === "published" || r.job.state === "publishing",
    ).length;
    const rejected = rows.filter((r) => r.job.state === "rejected").length;
    return { approved, rejected, total: approved + rejected };
  }, [rows]);

  const filtered = useMemo(() => {
    if (tab === "approved") {
      return rows.filter((r) => r.job.state === "published" || r.job.state === "publishing");
    }
    if (tab === "rejected") return rows.filter((r) => r.job.state === "rejected");
    return rows;
  }, [rows, tab]);

  async function regenerateCaption(jobId: string) {
    setRegenId(jobId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "regenerate_caption" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Regenerate failed");
      const nextCaption = String(data.job?.payload?.caption ?? "");
      setDrafts((prev) => ({ ...prev, [jobId]: nextCaption }));
      setRows((prev) =>
        prev.map((row) =>
          row.job.id === jobId && data.job
            ? { ...row, job: { ...row.job, ...data.job, payload: data.job.payload } }
            : row,
        ),
      );
      setNotice("Caption regenerated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Regenerate failed");
    } finally {
      setRegenId(null);
    }
  }

  async function saveCaption(jobId: string) {
    const caption = (drafts[jobId] ?? "").trim();
    if (!caption) {
      setError("Caption cannot be empty");
      return;
    }
    setSavingId(jobId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_caption", caption }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Save failed");
      setNotice("Caption saved.");
      setRows((prev) =>
        prev.map((row) =>
          row.job.id === jobId && data.job
            ? { ...row, job: { ...row.job, ...data.job, payload: data.job.payload } }
            : row,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSavingId(null);
    }
  }

  async function unlockRepost(jobId: string) {
    setUnlockId(jobId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unlock_repost" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Unlock failed");
      setNotice("Repost unlocked — /POST is available again.");
      setRows((prev) =>
        prev.map((row) =>
          row.job.id === jobId && data.job
            ? { ...row, job: { ...row.job, ...data.job, payload: data.job.payload } }
            : row,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unlock failed");
    } finally {
      setUnlockId(null);
    }
  }

  async function postJob(jobId: string) {
    setPostingId(jobId);
    setNotice(null);
    setError(null);
    try {
      const caption = (drafts[jobId] ?? "").trim();
      // Persist latest draft before posting so the live post matches the editor.
      if (caption) {
        const saveRes = await fetch(`/api/jobs/${jobId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "update_caption", caption }),
        });
        if (!saveRes.ok) {
          const data = await saveRes.json();
          throw new Error(data.error ?? "Could not save caption before post");
        }
      }
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "post", caption }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Post failed");
      const externalId = data.job?.payload?.publishedExternalId as string | undefined;
      setNotice(externalId ? `Posted — id ${externalId}` : "Posted.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Post failed");
      await load();
    } finally {
      setPostingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs muted normal-case tracking-normal max-w-2xl">
          Edit the caption here before posting. Approve never auto-publishes — /POST goes live on X
          or YouTube. If you delete a live post, use /UNLOCK REPOST then /POST again.
        </p>
        <div className="flex flex-wrap gap-2 text-[10px]">
          {(
            [
              ["approved", `/APPROVED (${counts.approved})`],
              ["rejected", `/REJECTED (${counts.rejected})`],
              ["all", `/ALL (${counts.total})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="ghost-btn"
              data-active={tab === id ? "true" : undefined}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
          <button type="button" className="stamp-btn" onClick={() => void load()}>
            /REFRESH
          </button>
        </div>
      </div>

      <div className="panel px-3 py-2 flex flex-wrap gap-4 text-[10px]">
        <span>
          /APPROVED <strong className="ml-1 tracking-normal">{counts.approved}</strong>
        </span>
        <span>
          /REJECTED <strong className="ml-1 tracking-normal">{counts.rejected}</strong>
        </span>
        <span>
          /TOTAL <strong className="ml-1 tracking-normal">{counts.total}</strong>
        </span>
        {counts.total > 0 ? (
          <span className="muted normal-case tracking-normal">
            {Math.round((counts.approved / counts.total) * 100)}% approve rate
          </span>
        ) : null}
      </div>

      {notice ? <div className="panel p-3 text-xs normal-case tracking-normal">{notice}</div> : null}
      {error ? <div className="panel p-3 text-xs normal-case tracking-normal">{error}</div> : null}

      {filtered.length === 0 ? (
        <section className="panel p-8 text-center relative overflow-hidden">
          <SketchArt
            piece="glyph"
            tone="stamp"
            className="mx-auto mb-4 h-28 w-28 sm:h-36 sm:w-36 stamp-drop"
          />
          <div className="relative">
            <div className="text-[10px] muted mb-3">/HISTORY EMPTY</div>
            <h2 className="font-display text-3xl tracking-[0.1em] mb-3">NO DECISIONS YET</h2>
            <p className="text-sm normal-case tracking-normal muted max-w-lg mx-auto">
              Approve or reject clips on /APPROVALS and they’ll show up here.
            </p>
          </div>
        </section>
      ) : (
        <div className="grid gap-4">
          {filtered.map(({ job, owned, source }) => {
            const isApproved = job.state === "published" || job.state === "publishing";
            const alreadyPosted = Boolean(job.payload.publishedExternalId);
            const canPost =
              isApproved &&
              !alreadyPosted &&
              job.state !== "publishing" &&
              (owned?.platform === "x" || owned?.platform === "youtube");
            const posting = postingId === job.id || job.state === "publishing";
            const draft = drafts[job.id] ?? job.payload.caption ?? "";
            const dirty = draft.trim() !== (job.payload.caption ?? "").trim();
            const ogWarn = looksLikeOriginal(draft, job.payload.title);

            return (
              <article
                key={job.id}
                className="panel p-3 sm:p-4 grid gap-4 min-w-0 lg:grid-cols-[minmax(0,240px)_minmax(0,1fr)]"
              >
                <div className="aspect-[9/16] max-h-[320px] w-full max-w-sm mx-auto lg:mx-0 overflow-hidden bg-transparent">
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
                <div className="space-y-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2 text-[10px] muted">
                    <span
                      className="ghost-btn"
                      data-tone={job.state === "rejected" ? undefined : "mark"}
                      data-active="true"
                    >
                      /
                      {job.state === "rejected"
                        ? "REJECTED"
                        : alreadyPosted
                          ? "POSTED"
                          : job.state === "publishing"
                            ? "POSTING"
                            : "APPROVED"}
                    </span>
                    <span>
                      /{owned?.platform} · {owned?.handle}
                    </span>
                  </div>
                  <h2 className="font-display text-2xl tracking-[0.08em] normal-case">
                    {job.payload.title ?? "Untitled clip"}
                  </h2>
                  <p className="muted normal-case tracking-normal">
                    source {source?.handle ?? "—"} · decided{" "}
                    {new Date(job.updatedAt ?? job.createdAt).toLocaleString()}
                  </p>
                  <p className="text-[11px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5">
                    {engagementLabel(job.payload.engagement)}
                    {job.payload.durationSeconds != null
                      ? ` · ${Math.round(job.payload.durationSeconds)}s`
                      : ""}
                  </p>
                  {ownedPerformanceLabel(job.payload.ownedPerformance) ? (
                    <p className="text-[11px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5">
                      {ownedPerformanceLabel(job.payload.ownedPerformance)}
                      {job.payload.outcomeLabel ? ` · ${job.payload.outcomeLabel}` : ""}
                    </p>
                  ) : alreadyPosted ? (
                    <p className="text-[11px] muted normal-case tracking-normal">
                      /POSTED · stats pending — refresh on /METRICS
                    </p>
                  ) : null}
                  {job.payload.rankWhy ? (
                    <p className="text-[11px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5">
                      /WHY QUEUED · {job.payload.rankWhy}
                    </p>
                  ) : null}
                  {job.payload.rejectReason ? (
                    <p className="text-[11px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5">
                      /REJECT · {job.payload.rejectReason}
                    </p>
                  ) : null}
                  {job.payload.llm?.reason ? (
                    <p className="text-[11px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5">
                      /WHY CAPTION · {job.payload.llm.reason}
                    </p>
                  ) : null}
                  {job.payload.suggestPost ? (
                    <p className="text-[11px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5">
                      /SUGGEST POST · {(job.payload.suggestPost.confidence * 100).toFixed(0)}% —{" "}
                      {job.payload.suggestPost.reason}
                    </p>
                  ) : null}

                  <label className="block text-[10px] muted tracking-[0.15em]">
                    /CAPTION
                    <textarea
                      className="mt-1 w-full min-h-[88px] border border-ink bg-white/50 px-2 py-2 text-xs normal-case tracking-normal"
                      value={draft}
                      disabled={job.state === "rejected"}
                      onChange={(e) =>
                        setDrafts((prev) => ({ ...prev, [job.id]: e.target.value }))
                      }
                    />
                  </label>
                  {ogWarn ? (
                    <p className="text-[10px] normal-case tracking-normal">
                      Looks like the original title — rewrite before posting.
                    </p>
                  ) : null}

                  {job.payload.publishError ? (
                    <p className="normal-case tracking-normal text-[11px]">
                      Publish note: {job.payload.publishError}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2 pt-1">
                    {job.state !== "rejected" ? (
                      <>
                        <button
                          type="button"
                          className="ghost-btn"
                          disabled={regenId === job.id || posting}
                          onClick={() => void regenerateCaption(job.id)}
                        >
                          {regenId === job.id ? "/REGENERATING…" : "/REGENERATE CAPTION"}
                        </button>
                        <button
                          type="button"
                          className="ghost-btn"
                          disabled={savingId === job.id || !dirty}
                          onClick={() => void saveCaption(job.id)}
                        >
                          {savingId === job.id ? "/SAVING…" : "/SAVE CAPTION"}
                        </button>
                      </>
                    ) : null}
                    {canPost ? (
                      <button
                        type="button"
                        className="stamp-btn"
                        disabled={posting || ogWarn}
                        onClick={() => void postJob(job.id)}
                      >
                        {posting
                          ? "/POSTING…"
                          : owned?.platform === "x"
                            ? "/POST TO X"
                            : "/POST TO YOUTUBE"}
                      </button>
                    ) : null}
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
                    {job.payload.previewUrl ? (
                      <a
                        className="ghost-btn"
                        href={job.payload.previewUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        /OPEN RENDER
                      </a>
                    ) : null}
                    {alreadyPosted && job.payload.publishedExternalId ? (
                      <>
                        {owned?.platform === "x" ? (
                          <a
                            className="ghost-btn"
                            data-active="true"
                            href={`https://x.com/i/status/${job.payload.publishedExternalId}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            /VIEW ON X
                          </a>
                        ) : (
                          <a
                            className="ghost-btn"
                            data-active="true"
                            href={`https://youtube.com/shorts/${job.payload.publishedExternalId}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            /VIEW ON YT
                          </a>
                        )}
                        <button
                          type="button"
                          className="ghost-btn"
                          disabled={unlockId === job.id || posting}
                          onClick={() => void unlockRepost(job.id)}
                        >
                          {unlockId === job.id ? "/UNLOCKING…" : "/UNLOCK REPOST"}
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
