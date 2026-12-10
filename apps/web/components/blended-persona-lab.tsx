"use client";

import type { ReactNode } from "react";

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

export function BlendedPersonaLab({
  brief,
  eventCount,
  compact = false,
  updateAction,
}: {
  brief: BlendedBriefLab | null | undefined;
  eventCount?: number;
  compact?: boolean;
  updateAction?: ReactNode;
}) {
  if (!brief) {
    return (
      <p className="text-xs muted normal-case tracking-normal">
        No blended persona yet — run observe to start the training lab.
      </p>
    );
  }

  const kinds = Object.entries(brief.kindBreakdown ?? {}).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  const latestLog = brief.updateLog?.[0];
  const description = brief.longDescription?.trim() || brief.summary?.trim() || "";

  return (
    <div className={`space-y-3 ${compact ? "" : ""}`}>
      <Section title="/PERSONA PROFILE" action={updateAction}>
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
        <p className="text-[11px] muted normal-case tracking-normal">
          {eventCount != null ? `${eventCount} events in KB` : null}
          {eventCount != null && formatWhen(brief.updatedAt) ? " · " : null}
          {formatWhen(brief.updatedAt) ? `brief updated ${formatWhen(brief.updatedAt)}` : null}
          {latestLog?.newEventsSincePrior != null
            ? ` · last fold +${latestLog.newEventsSincePrior} new`
            : null}
        </p>
      </Section>

      {!compact ? (
        <div className="grid gap-3 lg:grid-cols-2">
          <Section title="/CADENCE">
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
          </Section>
        </div>
      ) : null}

      <div className={`grid gap-3 ${compact ? "" : "lg:grid-cols-2"}`}>
        <Section title="/VOICE TRAITS">
          <NoteList items={brief.voiceTraits} empty="No voice traits yet." />
        </Section>
        <Section title="/TOPICS">
          <NoteList items={brief.topics} empty="No topics yet." />
        </Section>
        <Section title="/TONE">
          <NoteList items={brief.toneNotes} empty="No tone notes yet." />
        </Section>
        <Section title="/CONTENT MIX">
          <NoteList items={brief.contentMixNotes} empty="No content-mix notes yet." />
        </Section>
        <Section title="/QUOTE STYLE">
          <NoteList items={brief.quoteStyleNotes} empty="No quote-style notes yet." />
        </Section>
        <Section title="/REPLY STYLE">
          <NoteList items={brief.replyStyleNotes} empty="No reply-style notes yet." />
        </Section>
        <Section title="/OWN-THREAD">
          <NoteList items={brief.ownThreadReplyNotes} empty="No own-thread notes yet." />
        </Section>
        <Section title="/AVOID">
          <NoteList items={brief.avoidNotes} empty="No avoid notes yet." />
        </Section>
      </div>

      <Section title="/TWEAK HINTS">
        <NoteList
          items={brief.tweakHints}
          empty="No tweak hints yet — update persona after more observes."
        />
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

      {brief.sampleHooks?.length ? (
        <Section title="/SAMPLE HOOKS">
          <NoteList items={brief.sampleHooks} />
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
