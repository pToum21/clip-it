"use client";

import { useEffect, useState } from "react";
import { formatEventMessage } from "@/lib/watch-errors";
import { SketchArt } from "@/components/sketch-art";

type EventRow = {
  id: string;
  kind: string;
  message: string;
  createdAt: string;
};

type AccountRow = {
  id: string;
  platform: string;
  handle: string;
  status: string;
};

export function LivePanel() {
  const [events, setEvents] = useState<EventRow[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const [eventsRes, accountsRes] = await Promise.all([
        fetch("/api/events"),
        fetch("/api/accounts"),
      ]);
      const eventsData = await eventsRes.json();
      const accountsData = await accountsRes.json();
      if (!eventsRes.ok) throw new Error(eventsData.error ?? "Failed to load events");
      if (!accountsRes.ok) throw new Error(accountsData.error ?? "Failed to load accounts");
      setEvents(eventsData.events ?? []);
      setAccounts(accountsData.accounts ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load live feed");
    }
  }

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 4000);
    return () => clearInterval(id);
  }, []);

  return (
    <div className="space-y-4">
      {error ? (
        <div className="panel p-4 text-xs normal-case tracking-normal">
          {error}. If this persists, restart Docker Postgres (`docker compose restart postgres`).
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[1.4fr_0.8fr]">
        <section className="panel p-4 scratch-in relative overflow-hidden">
          <SketchArt
            piece="cloud"
            tone="ghost"
            className="absolute -left-20 top-0 w-44 sm:w-56 opacity-[0.18] cloud-drift"
          />
          <div className="relative flex items-end justify-between gap-3 mb-4">
            <div>
              <div className="text-[10px] muted">/STATUS</div>
              <p className="text-sm normal-case tracking-normal font-medium">
                Clipsey agent event log — watch, approve, reject, and errors.
              </p>
            </div>
            <span className="ghost-btn flicker" data-tone="mark" data-active="true">
              <span className="mark-dot" aria-hidden />
              LIVE
            </span>
          </div>

          <div className="relative space-y-2 text-xs max-h-[70vh] overflow-y-auto pr-1">
            {events.map((event) => (
              <div key={event.id} className="border border-ink/30 bg-white/40 px-3 py-2">
                <div className="flex justify-between gap-3 muted text-[10px]">
                  <span>{event.kind}</span>
                  <span>{new Date(event.createdAt).toLocaleTimeString()}</span>
                </div>
                <div className="mt-1 normal-case tracking-normal break-words">
                  {formatEventMessage(event.kind, event.message)}
                </div>
              </div>
            ))}
            {events.length === 0 && !error ? (
              <div className="muted normal-case tracking-normal">No agent events yet.</div>
            ) : null}
          </div>
        </section>

        <section className="panel p-4">
          <div className="text-[10px] muted mb-3">/OWNED ACCOUNTS</div>
          <ul className="space-y-2 text-xs">
            {accounts.map((account) => (
              <li key={account.id} className="check-row border border-ink/20">
                <span className="check-box">{account.status === "active" ? "x" : ""}</span>
                <div className="flex-1">
                  <div className="flex justify-between gap-2">
                    <span>{account.platform}</span>
                    <span className="muted">{account.status}</span>
                  </div>
                  <div className="normal-case tracking-normal">{account.handle}</div>
                </div>
              </li>
            ))}
            {accounts.length === 0 && !error ? (
              <li className="muted normal-case tracking-normal">No owned accounts yet.</li>
            ) : null}
          </ul>
        </section>
      </div>

      <section className="panel p-6 relative overflow-hidden">
        <SketchArt
          tone="ghost"
          className="absolute -right-10 sm:-right-6 -bottom-16 sm:-bottom-20 w-[200px] sm:w-[280px] rotate-[-18deg]"
        />
        <div className="relative max-w-xl">
          <div className="text-[10px] muted mb-2">/PIPELINE</div>
          <h2 className="font-display text-3xl tracking-[0.08em] mb-3">
            OBSERVE → RANK → EDIT → APPROVE → LEARN
          </h2>
          <p className="text-sm normal-case tracking-normal muted mb-4">
            Dual-track memory: proven source success (A) plus our posted outcomes (B).
          </p>
          <div className="flex flex-wrap gap-2">
            <a href="/watchlist" className="stamp-btn-mark">
              /ADD SOURCES
            </a>
            <a href="/accounts" className="ghost-btn">
              /CONNECT ACCOUNTS
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
