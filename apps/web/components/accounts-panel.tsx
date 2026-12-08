"use client";

import { ACTIVE_PLATFORMS, type OwnedAccount, type Platform } from "@clipsey/shared";
import { useEffect, useState } from "react";

type AccountRow = OwnedAccount & {
  createdAt?: string;
  updatedAt?: string;
  externalChannelId?: string | null;
  oauthTokens?: { accessToken?: string } | null;
  autopilotEnabled?: number;
  autopilotMinConfidence?: number;
  identityPack: OwnedAccount["identityPack"] & {
    brandBrief?: {
      summary?: string;
      doList?: string[];
      dontList?: string[];
      updatedAt?: string;
    };
  };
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
      setAccounts(data.accounts ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    const params = new URLSearchParams(window.location.search);
    const yt = params.get("yt");
    if (yt === "connected") setNotice("YouTube connected.");
    if (yt === "error") setNotice(`YouTube OAuth error: ${params.get("msg") ?? "unknown"}`);
    if (yt === "config") setNotice("Add GOOGLE_CLIENT_ID / SECRET to .env.local first.");
    const x = params.get("x");
    if (x === "connected") setNotice("X connected — add mentors on /WATCHLIST, then /MENTORS observe.");
    if (x === "error") setNotice(`X OAuth error: ${params.get("msg") ?? "unknown"}`);
    if (x === "config") setNotice("Add X_CLIENT_ID / X_CLIENT_SECRET on Vercel first.");
    if (x === "missing") setNotice("X OAuth missing code/state — try Connect again.");
  }, []);

  async function toggleAutopilot(account: AccountRow) {
    setError(null);
    try {
      const res = await fetch(`/api/accounts/${account.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autopilotEnabled: !account.autopilotEnabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Update failed");
      setNotice(
        data.account?.autopilotEnabled
          ? "Autopilot suggestions ON — high-confidence clips get flagged on History."
          : "Autopilot suggestions OFF.",
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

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
            placeholder="@clipsey.tt"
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
                    <div className="text-[10px] muted">/{account.platform}</div>
                    <h2 className="font-display text-xl tracking-[0.1em]">
                      {account.identityPack.displayName}
                    </h2>
                    <p className="text-xs normal-case tracking-normal mt-1">{account.handle}</p>
                  </div>
                  <span
                    className="ghost-btn text-[10px]"
                    data-tone={account.status === "active" ? "mark" : undefined}
                    data-active={account.status === "active" ? "true" : undefined}
                  >
                    {account.status}
                  </span>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-2 text-[10px]">
                  <div className="border border-ink/20 p-2">
                    <dt className="muted">Daily cap</dt>
                    <dd>{account.dailyCap}</dd>
                  </div>
                  <div className="border border-ink/20 p-2">
                    <dt className="muted">OAuth</dt>
                    <dd>{connected ? "connected" : "not connected"}</dd>
                  </div>
                </dl>
                {account.identityPack.brandBrief?.summary ||
                account.identityPack.brandBrief?.doList?.length ||
                account.identityPack.brandBrief?.dontList?.length ? (
                  <div className="mt-3 text-[10px] normal-case tracking-normal border border-ink/20 bg-white/40 px-2 py-1.5 space-y-1">
                    {account.identityPack.brandBrief.summary ? (
                      <p>/BRAND · {account.identityPack.brandBrief.summary}</p>
                    ) : (
                      <p>/BRAND</p>
                    )}
                    {account.identityPack.brandBrief.doList?.length ? (
                      <p>do: {account.identityPack.brandBrief.doList.slice(0, 4).join(" · ")}</p>
                    ) : null}
                    {account.identityPack.brandBrief.dontList?.length ? (
                      <p>
                        don&apos;t:{" "}
                        {account.identityPack.brandBrief.dontList.slice(0, 4).join(" · ")}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2 items-center">
                  <button
                    type="button"
                    className="ghost-btn"
                    data-active={account.autopilotEnabled ? "true" : undefined}
                    data-tone={account.autopilotEnabled ? "mark" : undefined}
                    onClick={() => void toggleAutopilot(account)}
                  >
                    {account.autopilotEnabled ? "/AUTOPILOT ON" : "/AUTOPILOT OFF"}
                  </button>
                  <span className="text-[10px] muted normal-case tracking-normal">
                    suggest ≥ {Math.round((account.autopilotMinConfidence ?? 0.75) * 100)}%
                    confidence (kill switch — never posts without History /POST yet)
                  </span>
                </div>
                {account.platform === "youtube" ? (
                  <div className="mt-3">
                    <a className="stamp-btn text-[10px]" href={`/api/auth/youtube/start?ownedAccountId=${account.id}`}>
                      {connected ? "/RECONNECT YOUTUBE" : "/CONNECT YOUTUBE"}
                    </a>
                  </div>
                ) : account.platform === "x" ? (
                  <div className="mt-3 space-y-2">
                    <a className="stamp-btn text-[10px]" href={`/api/auth/x/start?ownedAccountId=${account.id}`}>
                      {connected ? "/RECONNECT X" : "/CONNECT X"}
                    </a>
                    <p className="text-[10px] muted normal-case tracking-normal">
                      Connect once, then use /POST on History to publish. Needs X API credits.
                    </p>
                  </div>
                ) : (
                  <p className="mt-3 text-[10px] muted normal-case tracking-normal">
                    OAuth for this platform comes after YouTube publish works.
                  </p>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
