"use client";

import { useEffect, useState, type ReactNode } from "react";

type Cadence = {
  postsPerDay?: number;
  quotesPerDay?: number;
  repostsPerDay?: number;
  repliesPerDay?: number;
  peakHoursEt?: number[];
  mediaShare?: number;
  sampleDays?: number;
  eventCount?: number;
};

type UpdateLog = {
  at: string;
  eventCount: number;
  newEventsSincePrior?: number;
  summaryDelta?: string;
  addedToneNotes?: string[];
  addedTopics?: string[];
  addedOwnThreadNotes?: string[];
  addedAvoidNotes?: string[];
  tweakHints?: string[];
};

export type BlendedBriefLab = {
  summary?: string;
  longDescription?: string;
  cadence?: Cadence;
  topWhyTags?: Array<{ tag: string; count: number }>;
  kindBreakdown?: Partial<Record<string, number>>;
  voiceTraits?: string[];
  topics?: string[];
  contentMixNotes?: string[];
  quoteStyleNotes?: string[];
  replyStyleNotes?: string[];
  avoidNotes?: string[];
  toneNotes?: string[];
  sampleHooks?: string[];
  ownThreadReplyNotes?: string[];
  evidenceSnippets?: Array<{
    text: string;
    kind?: string;
    whyTag?: string;
    whyReason?: string;
    mentorHandle?: string;
  }>;
  tweakHints?: string[];
  updateLog?: UpdateLog[];
  updatedAt?: string;
  humanEditedAt?: string;
};

function formatWhen(iso?: string | null) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function linesToList(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function listToLines(items?: string[]): string {
  return (items ?? []).join("\n");
}

function NoteList({ items, empty }: { items?: string[]; empty?: string }) {
  if (!items?.length) {
    return empty ? <p className="text-[11px] muted normal-case tracking-normal">{empty}</p> : null;
  }
  return (
    <ul className="space-y-1 text-xs normal-case tracking-normal">
      {items.map((item, i) => (
        <li
          key={`${i}-${item.slice(0, 28)}`}
          className="border border-ink/15 bg-white/30 px-2 py-1"
        >
          {item}
        </li>
      ))}
    </ul>
  );
}

function NotesEditor({
  value,
  onChange,
  rows = 5,
  placeholder,
}: {
  value: string;
  onChange: (next: string) => void;
  rows?: number;
  placeholder?: string;
}) {
  return (
    <textarea
      className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-xs normal-case tracking-normal leading-relaxed"
      rows={rows}
      value={value}
      placeholder={placeholder ?? "One item per line"}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function Section({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <article className="border border-ink/20 bg-white/35 px-3 py-2 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[10px] muted">{title}</div>
        {action}
      </div>
      {children}
    </article>
  );
}

type DraftState = {
  summary: string;
  longDescription: string;
  voiceTraits: string;
  topics: string;
  toneNotes: string;
  contentMixNotes: string;
  quoteStyleNotes: string;
  replyStyleNotes: string;
  ownThreadReplyNotes: string;
  avoidNotes: string;
  tweakHints: string;
  sampleHooks: string;
  postsPerDay: string;
  quotesPerDay: string;
  repostsPerDay: string;
  repliesPerDay: string;
  peakHoursEt: string;
  mediaSharePct: string;
};

function briefToDraft(brief: BlendedBriefLab): DraftState {
  return {
    summary: brief.summary ?? "",
    longDescription: brief.longDescription ?? "",
    voiceTraits: listToLines(brief.voiceTraits),
    topics: listToLines(brief.topics),
    toneNotes: listToLines(brief.toneNotes),
    contentMixNotes: listToLines(brief.contentMixNotes),
    quoteStyleNotes: listToLines(brief.quoteStyleNotes),
    replyStyleNotes: listToLines(brief.replyStyleNotes),
    ownThreadReplyNotes: listToLines(brief.ownThreadReplyNotes),
    avoidNotes: listToLines(brief.avoidNotes),
    tweakHints: listToLines(brief.tweakHints),
    sampleHooks: listToLines(brief.sampleHooks),
    postsPerDay: String(brief.cadence?.postsPerDay ?? ""),
    quotesPerDay: String(brief.cadence?.quotesPerDay ?? ""),
    repostsPerDay: String(brief.cadence?.repostsPerDay ?? ""),
    repliesPerDay: String(brief.cadence?.repliesPerDay ?? ""),
    peakHoursEt: (brief.cadence?.peakHoursEt ?? []).join(", "),
    mediaSharePct:
      brief.cadence?.mediaShare != null
        ? String(Math.round(brief.cadence.mediaShare * 100))
        : "",
  };
}

export function BlendedPersonaLab({
  brief,
  eventCount,
  compact = false,
  updateAction,
  ownedAccountId,
  editable = false,
  onBriefSaved,
}: {
  brief: BlendedBriefLab | null | undefined;
  eventCount?: number;
  compact?: boolean;
  updateAction?: ReactNode;
  ownedAccountId?: string;
  editable?: boolean;
  onBriefSaved?: (brief: BlendedBriefLab) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);

  useEffect(() => {
    if (!brief || editing) return;
    setDraft(briefToDraft(brief));
  }, [brief, editing]);

  if (!brief) {
    return (
      <p className="text-xs muted normal-case tracking-normal">
        No blended persona yet — run observe to start the training lab.
      </p>
    );
  }

  const activeBrief = brief;
  const kinds = Object.entries(activeBrief.kindBreakdown ?? {}).sort(
    (a, b) => (b[1] ?? 0) - (a[1] ?? 0),
  );
  const latestLog = activeBrief.updateLog?.[0];
  const description =
    activeBrief.longDescription?.trim() || activeBrief.summary?.trim() || "";
  const canEdit = Boolean(editable && ownedAccountId);
  const showEditor = canEdit && editing && draft;

  function setField<K extends keyof DraftState>(key: K, value: DraftState[K]) {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  function startEdit() {
    setSaveError(null);
    setDraft(briefToDraft(activeBrief));
    setEditing(true);
  }

  function cancelEdit() {
    setSaveError(null);
    setDraft(briefToDraft(activeBrief));
    setEditing(false);
  }

  async function saveEdit() {
    if (!ownedAccountId || !draft) return;
    setSaving(true);
    setSaveError(null);
    try {
      const peakHoursEt = draft.peakHoursEt
        .split(/[,\s]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n >= 0 && n <= 23);
      const mediaPct = Number(draft.mediaSharePct);
      const res = await fetch("/api/brain/mentor-brief", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ownedAccountId,
          summary: draft.summary,
          longDescription: draft.longDescription,
          voiceTraits: linesToList(draft.voiceTraits),
          topics: linesToList(draft.topics),
          toneNotes: linesToList(draft.toneNotes),
          contentMixNotes: linesToList(draft.contentMixNotes),
          quoteStyleNotes: linesToList(draft.quoteStyleNotes),
          replyStyleNotes: linesToList(draft.replyStyleNotes),
          ownThreadReplyNotes: linesToList(draft.ownThreadReplyNotes),
          avoidNotes: linesToList(draft.avoidNotes),
          tweakHints: linesToList(draft.tweakHints),
          sampleHooks: linesToList(draft.sampleHooks),
          cadence: {
            postsPerDay: draft.postsPerDay === "" ? undefined : Number(draft.postsPerDay),
            quotesPerDay: draft.quotesPerDay === "" ? undefined : Number(draft.quotesPerDay),
            repostsPerDay: draft.repostsPerDay === "" ? undefined : Number(draft.repostsPerDay),
            repliesPerDay: draft.repliesPerDay === "" ? undefined : Number(draft.repliesPerDay),
            peakHoursEt,
            mediaShare: Number.isFinite(mediaPct) ? mediaPct / 100 : undefined,
            sampleDays: activeBrief.cadence?.sampleDays,
            eventCount: activeBrief.cadence?.eventCount,
          },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Save failed");
      const nextBrief = (json.brief ?? json) as BlendedBriefLab;
      onBriefSaved?.(nextBrief);
      setEditing(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  const editActions = canEdit ? (
    <div className="flex items-center gap-2">
      {updateAction}
      {editing ? (
        <>
          <button
            type="button"
            className="ghost-btn text-[10px] px-2 py-1"
            disabled={saving}
            onClick={cancelEdit}
          >
            /CANCEL
          </button>
          <button
            type="button"
            className="stamp-btn text-[10px] px-2 py-1"
            disabled={saving}
            onClick={() => void saveEdit()}
          >
            {saving ? "/SAVING…" : "/SAVE"}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="ghost-btn text-[10px] px-2 py-1"
          onClick={startEdit}
        >
          /EDIT
        </button>
      )}
    </div>
  ) : (
    updateAction
  );

  return (
    <div className="space-y-3">
      {saveError ? (
        <p className="text-[11px] normal-case tracking-normal" data-tone="mark">
          {saveError}
        </p>
      ) : null}

      <Section title="/PERSONA PROFILE" action={editActions}>
        {showEditor ? (
          <div className="space-y-2">
            <label className="block space-y-1">
              <span className="text-[10px] muted">Headline</span>
              <input
                className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-sm normal-case tracking-normal"
                value={draft.summary}
                onChange={(e) => setField("summary", e.target.value)}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[10px] muted">Long description</span>
              <textarea
                className="w-full border border-ink/25 bg-white/70 px-2 py-1.5 text-sm normal-case tracking-normal leading-relaxed"
                rows={5}
                value={draft.longDescription}
                onChange={(e) => setField("longDescription", e.target.value)}
              />
            </label>
          </div>
        ) : (
          <>
            {brief.summary ? (
              <p className="text-sm normal-case tracking-normal font-medium">{brief.summary}</p>
            ) : null}
            {description && description !== brief.summary ? (
              <p className="text-sm normal-case tracking-normal whitespace-pre-wrap leading-relaxed">
                {description}
              </p>
            ) : !brief.summary ? (
              <p className="text-sm normal-case tracking-normal">No description yet.</p>
            ) : null}
          </>
        )}
        <p className="text-[11px] muted normal-case tracking-normal">
          {eventCount != null ? `${eventCount} events in KB` : null}
          {eventCount != null && formatWhen(brief.updatedAt) ? " · " : null}
          {formatWhen(brief.updatedAt) ? `brief updated ${formatWhen(brief.updatedAt)}` : null}
          {brief.humanEditedAt ? " · human-edited" : null}
          {latestLog?.newEventsSincePrior != null
            ? ` · last fold +${latestLog.newEventsSincePrior} new`
            : null}
        </p>
        {canEdit && !editing ? (
          <p className="text-[11px] muted normal-case tracking-normal">
            /EDIT to change voice, topics, tone, styles, and cadence. One note per line.
          </p>
        ) : null}
      </Section>

      {!compact ? (
        <div className="grid gap-3 lg:grid-cols-2">
          <Section title="/CADENCE">
            {showEditor ? (
              <div className="grid gap-2 sm:grid-cols-2 text-xs normal-case tracking-normal">
                {(
                  [
                    ["postsPerDay", "posts/day"],
                    ["quotesPerDay", "quotes/day"],
                    ["repostsPerDay", "reposts/day"],
                    ["repliesPerDay", "replies/day"],
                    ["mediaSharePct", "media share %"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="space-y-1">
                    <span className="text-[10px] muted">{label}</span>
                    <input
                      type="number"
                      step="0.1"
                      className="w-full border border-ink/25 bg-white/70 px-2 py-1"
                      value={draft[key]}
                      onChange={(e) => setField(key, e.target.value)}
                    />
                  </label>
                ))}
                <label className="space-y-1 sm:col-span-2">
                  <span className="text-[10px] muted">peak hours ET (comma-separated)</span>
                  <input
                    className="w-full border border-ink/25 bg-white/70 px-2 py-1"
                    value={draft.peakHoursEt}
                    onChange={(e) => setField("peakHoursEt", e.target.value)}
                  />
                </label>
                <p className="sm:col-span-2 text-[11px] muted">
                  Cadence is recomputed from events on the next persona fold; edits stick until then.
                </p>
              </div>
            ) : (
              <ul className="text-xs normal-case tracking-normal space-y-1">
                <li>posts/day ~{(brief.cadence?.postsPerDay ?? 0).toFixed(1)}</li>
                <li>quotes/day ~{(brief.cadence?.quotesPerDay ?? 0).toFixed(1)}</li>
                <li>reposts/day ~{(brief.cadence?.repostsPerDay ?? 0).toFixed(1)}</li>
                <li>replies/day ~{(brief.cadence?.repliesPerDay ?? 0).toFixed(1)}</li>
                <li>
                  peak hours ET: {(brief.cadence?.peakHoursEt ?? []).join(", ") || "—"}
                </li>
                <li>media share {Math.round((brief.cadence?.mediaShare ?? 0) * 100)}%</li>
                {brief.cadence?.sampleDays != null ? (
                  <li>sample window ~{brief.cadence.sampleDays.toFixed(1)} days</li>
                ) : null}
              </ul>
            )}
          </Section>

          <Section title="/KIND MIX">
            {kinds.length ? (
              <ul className="flex flex-wrap gap-2 text-[11px]">
                {kinds.map(([kind, count]) => (
                  <li
                    key={kind}
                    className="border border-ink/20 bg-white/40 px-2 py-1 normal-case tracking-normal"
                  >
                    {kind} · {count}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] muted normal-case tracking-normal">No kind mix yet.</p>
            )}
            {showEditor ? (
              <p className="text-[11px] muted normal-case tracking-normal">
                Kind mix stays derived from saved events (edit/remove particles to change it).
              </p>
            ) : null}
          </Section>
        </div>
      ) : null}

      <div className={`grid gap-3 ${compact ? "" : "lg:grid-cols-2"}`}>
        <Section title="/VOICE TRAITS">
          {showEditor ? (
            <NotesEditor
              value={draft.voiceTraits}
              onChange={(v) => setField("voiceTraits", v)}
              rows={6}
            />
          ) : (
            <NoteList items={brief.voiceTraits} empty="No voice traits yet." />
          )}
        </Section>
        <Section title="/TOPICS">
          {showEditor ? (
            <NotesEditor value={draft.topics} onChange={(v) => setField("topics", v)} rows={6} />
          ) : (
            <NoteList items={brief.topics} empty="No topics yet." />
          )}
        </Section>
        <Section title="/TONE">
          {showEditor ? (
            <NotesEditor
              value={draft.toneNotes}
              onChange={(v) => setField("toneNotes", v)}
              rows={7}
            />
          ) : (
            <NoteList items={brief.toneNotes} empty="No tone notes yet." />
          )}
        </Section>
        <Section title="/CONTENT MIX">
          {showEditor ? (
            <NotesEditor
              value={draft.contentMixNotes}
              onChange={(v) => setField("contentMixNotes", v)}
              rows={7}
            />
          ) : (
            <NoteList items={brief.contentMixNotes} empty="No content-mix notes yet." />
          )}
        </Section>
        <Section title="/QUOTE STYLE">
          {showEditor ? (
            <NotesEditor
              value={draft.quoteStyleNotes}
              onChange={(v) => setField("quoteStyleNotes", v)}
              rows={6}
            />
          ) : (
            <NoteList items={brief.quoteStyleNotes} empty="No quote-style notes yet." />
          )}
        </Section>
        <Section title="/REPLY STYLE">
          {showEditor ? (
            <NotesEditor
              value={draft.replyStyleNotes}
              onChange={(v) => setField("replyStyleNotes", v)}
              rows={6}
            />
          ) : (
            <NoteList items={brief.replyStyleNotes} empty="No reply-style notes yet." />
          )}
        </Section>
        <Section title="/OWN-THREAD">
          {showEditor ? (
            <NotesEditor
              value={draft.ownThreadReplyNotes}
              onChange={(v) => setField("ownThreadReplyNotes", v)}
              rows={5}
            />
          ) : (
            <NoteList items={brief.ownThreadReplyNotes} empty="No own-thread notes yet." />
          )}
        </Section>
        <Section title="/AVOID">
          {showEditor ? (
            <NotesEditor
              value={draft.avoidNotes}
              onChange={(v) => setField("avoidNotes", v)}
              rows={5}
            />
          ) : (
            <NoteList items={brief.avoidNotes} empty="No avoid notes yet." />
          )}
        </Section>
      </div>

      <Section title="/TWEAK HINTS">
        {showEditor ? (
          <NotesEditor
            value={draft.tweakHints}
            onChange={(v) => setField("tweakHints", v)}
            rows={4}
          />
        ) : (
          <NoteList
            items={brief.tweakHints}
            empty="No tweak hints yet — update persona after more observes."
          />
        )}
      </Section>

      {brief.topWhyTags?.length ? (
        <Section title="/WHY TAGS">
          <ul className="flex flex-wrap gap-2 text-[11px]">
            {brief.topWhyTags.map((t, i) => (
              <li
                key={`${t.tag}-${i}`}
                className="border border-ink/20 bg-white/40 px-2 py-1 normal-case tracking-normal"
              >
                {t.tag} · {t.count}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {showEditor || brief.sampleHooks?.length ? (
        <Section title="/SAMPLE HOOKS">
          {showEditor ? (
            <NotesEditor
              value={draft.sampleHooks}
              onChange={(v) => setField("sampleHooks", v)}
              rows={5}
            />
          ) : (
            <NoteList items={brief.sampleHooks} />
          )}
        </Section>
      ) : null}

      {brief.evidenceSnippets?.length ? (
        <Section title="/EVIDENCE">
          <ul className="space-y-2 text-xs normal-case tracking-normal">
            {brief.evidenceSnippets.map((e, i) => (
              <li
                key={`${i}-${e.text.slice(0, 24)}`}
                className="border border-ink/15 bg-white/30 px-2 py-2 space-y-1"
              >
                <div className="text-[10px] muted tracking-[0.08em]">
                  {[e.mentorHandle ? `@${e.mentorHandle.replace(/^@/, "")}` : null, e.kind, e.whyTag]
                    .filter(Boolean)
                    .join(" · ")
                    .toUpperCase()}
                </div>
                <p>{e.text}</p>
                {e.whyReason ? <p className="muted">why: {e.whyReason}</p> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {brief.updateLog?.length ? (
        <Section title="/LEARNING LOG">
          <ul className="space-y-2 text-xs normal-case tracking-normal">
            {brief.updateLog.map((entry, i) => (
              <li
                key={`${entry.at}-${i}`}
                className="border border-ink/15 bg-white/30 px-2 py-2 space-y-1"
              >
                <div className="text-[10px] muted tracking-[0.08em]">
                  {formatWhen(entry.at) ?? entry.at}
                  {entry.newEventsSincePrior != null
                    ? ` · +${entry.newEventsSincePrior} events`
                    : null}
                  {` · ${entry.eventCount} total`}
                </div>
                {entry.summaryDelta ? <p>{entry.summaryDelta}</p> : null}
                {entry.addedToneNotes?.length ? (
                  <p className="muted">+ tone: {entry.addedToneNotes.join(" · ")}</p>
                ) : null}
                {entry.addedTopics?.length ? (
                  <p className="muted">+ topics: {entry.addedTopics.join(" · ")}</p>
                ) : null}
                {entry.addedOwnThreadNotes?.length ? (
                  <p className="muted">+ own-thread: {entry.addedOwnThreadNotes.join(" · ")}</p>
                ) : null}
                {entry.addedAvoidNotes?.length ? (
                  <p className="muted">+ avoid: {entry.addedAvoidNotes.join(" · ")}</p>
                ) : null}
                {entry.tweakHints?.length ? (
                  <p className="muted">tweaks: {entry.tweakHints.join(" · ")}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}
