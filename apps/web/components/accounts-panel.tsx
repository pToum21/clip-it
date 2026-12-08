"use client";

import { ACTIVE_PLATFORMS, type OwnedAccount, type Platform } from "@clipsey/shared";
import { useEffect, useState } from "react";

type AccountRow = OwnedAccount & {
  createdAt?: string;
  updatedAt?: string;
  oauthTokens?: { accessToken?: string } | null;
  xMentorMode?: number;
  actionQueueEnabled?: number;
  observeStartedAt?: string | null;
  observeUntil?: string | null;
};

export function AccountsPanel() {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [handle, setHandle] = useState("");
  const [platform, setPlatform] = useState<Platform>("x");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/accounts");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load accounts");
      const rows = (data.accounts ?? []) as AccountRow[];
      setAccounts(rows.filter((a) => a.platform === "x"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    const params = new URLSearchParams(window.location.search);
    const x = params.get("x");
    if (x === "connected") setNotice("X connected — add mentors on /WATCHLIST, then run observe.");
    if (x === "error") setNotice(`X OAuth error: ${params.get("msg") ?? "unknown"}`);
    if (x === "config") setNotice("Add X_CLIENT_ID / X_CLIENT_SECRET on Vercel first.");
    if (x === "missing") setNotice("X OAuth missing code/state — try Connect again.");
  }, []);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform, handle }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Create failed");
      setHandle("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="muted text-xs normal-case tracking-normal max-w-2xl">
        V2 phase 1 is X-only. Keep your connected account (e.g. @Throwseidon), add mentors on
        /WATCHLIST, and learn for ~7 days before any posting queue.
      </p>

      <form onSubmit={onCreate} className="panel p-4 grid gap-3 md:grid-cols-[160px_1fr_auto]">
        <label className="text-[10px]">
          /PLATFORM
          <select
            className="mt-1 w-full border border-ink bg-transparent px-2 py-2"
            value={platform}
            onChange={(e) => setPlatform(e.target.value as Platform)}
          >
            {ACTIVE_PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="text-[10px]">
          /HANDLE
          <input
            className="mt-1 w-full border border-ink bg-transparent px-2 py-2 normal-case tracking-normal"
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            placeholder="@Throwseidon"
            required
          />
        </label>
        <div className="flex items-end">
          <button type="submit" className="stamp-btn w-full md:w-auto" disabled={saving}>
            {saving ? "/SAVING" : "/CREATE"}
          </button>
        </div>
      </form>

      {notice ? <div className="panel p-3 text-xs normal-case tracking-normal">{notice}</div> : null}
      {error ? <div className="panel p-3 text-xs normal-case tracking-normal">{error}</div> : null}

      {loading ? (
        <div className="panel p-4 text-xs muted">Loading accounts…</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {accounts.map((account) => {
            const connected = Boolean(account.oauthTokens?.accessToken);
            return (
              <article key={account.id} className="panel p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-[10px] muted">/X · MENTOR MODE</div>
                    <h2 className="font-display text-xl tracking-[0.1em]">
                      {account.identityPack.displayName}
                    </h2>
                    <p className="text-xs normal-case tracking-normal mt-1">{account.handle}</p>
                  </div>
                  <span
                    className="ghost-btn text-[10px]"
                    data-tone={connected ? "mark" : undefined}
                    data-active={connected ? "true" : undefined}
                  >
                    {connected ? "oauth on" : "oauth off"}
                  </span>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-2 text-[10px]">
                  <div className="border border-ink/20 p-2">
                    <dt className="muted">Action queue</dt>
                    <dd>OFF (phase 1)</dd>
                  </div>
                  <div className="border border-ink/20 p-2">
                    <dt className="muted">Observe</dt>
                    <dd>
                      {account.observeStartedAt
                        ? new Date(account.observeStartedAt).toLocaleDateString()
                        : "starts on first observe"}
                    </dd>
                  </div>
                </dl>
                <div className="mt-3 space-y-2">
                  <a
                    className="stamp-btn text-[10px]"
                    href={`/api/auth/x/start?ownedAccountId=${account.id}`}
                  >
                    {connected ? "/RECONNECT X" : "/CONNECT X"}
                  </a>
                  <p className="text-[10px] muted normal-case tracking-normal">
                    OAuth is for reading mentor timelines. No posting in phase 1.
                  </p>
                </div>
              </article>
            );
          })}
          {!accounts.length ? (
            <div className="panel p-4 text-xs normal-case tracking-normal muted">
              No X accounts yet — create one or reconnect @Throwseidon.
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
