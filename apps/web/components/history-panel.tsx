"use client";

import { useEffect, useMemo, useState } from "react";
import { engagementLabel } from "@/lib/format";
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
      engagement?: {
        viewCount?: number;
        likeCount?: number;
        commentCount?: number;
        channelFollowerCount?: number;
      };
    };
    createdAt: string;
    updatedAt: string;
  };
  owned: { handle: string; platform: string; oauthConnected?: boolean } | null;
  source: { handle: string; platform: string } | null;
};

type Tab = "approved" | "rejected" | "all";

export function HistoryPanel() {
  const [rows, setRows] = useState<JobRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("approved");
  const [postingId, setPostingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const res = await fetch("/api/jobs?states=published,rejected,publishing&limit=200");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load history");
      setRows(data.jobs ?? []);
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

  async function postJob(jobId: string) {
    setPostingId(jobId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "post" }),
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
          Approved clips land here. Press /POST when you want it live on X or YouTube — Approve never
          auto-publishes.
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
                  {job.payload.caption ? (
                    <p className="normal-case tracking-normal border border-ink/20 bg-white/35 px-2 py-2">
                      {job.payload.caption}
                    </p>
                  ) : null}
                  {job.payload.publishError ? (
                    <p className="normal-case tracking-normal text-[11px]">
                      Publish note: {job.payload.publishError}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2 pt-1">
                    {canPost ? (
                      <button
                        type="button"
                        className="stamp-btn"
                        disabled={posting}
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
                      owned?.platform === "x" ? (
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
                      )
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
