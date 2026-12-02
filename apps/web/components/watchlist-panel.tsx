"use client";

import { MAX_SOURCES_PER_OWNED, PLATFORMS, type OwnedAccount, type Platform, type SourceAccount } from "@clipsey/shared";
import { useEffect, useMemo, useState } from "react";

type WatchItem = {
  id: string;
  ownedAccountId: string;
  sourceAccountId: string;
  source: SourceAccount & { id: string };
};

export function WatchlistPanel() {
  const [accounts, setAccounts] = useState<OwnedAccount[]>([]);
  const [sources, setSources] = useState<(SourceAccount & { id: string })[]>([]);
  const [items, setItems] = useState<WatchItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [handle, setHandle] = useState("");
  const [platform, setPlatform] = useState<Platform>("youtube");
  const [niches, setNiches] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastNicheNote, setLastNicheNote] = useState<string | null>(null);

  const selected = useMemo(
    () => accounts.find((a) => a.id === selectedId) ?? accounts[0],
    [accounts, selectedId],
  );

  const watchedIds = useMemo(() => new Set(items.map((i) => i.sourceAccountId)), [items]);

  async function loadAccounts() {
    const res = await fetch("/api/accounts");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Failed to load accounts");
    setAccounts(data.accounts ?? []);
    if (!selectedId && data.accounts?.[0]?.id) {
      setSelectedId(data.accounts[0].id);
    }
  }

  async function loadSources() {
    const res = await fetch("/api/sources");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Failed to load sources");
    setSources(data.sources ?? []);
  }

  async function loadWatchlist(ownedAccountId: string) {
    const res = await fetch(`/api/watchlist?ownedAccountId=${ownedAccountId}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Failed to load watchlist");
    setItems(data.items ?? []);
  }

  async function refresh() {
    setError(null);
    try {
      await loadAccounts();
      await loadSources();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selected?.id) return;
    setPlatform(selected.platform);
    void loadWatchlist(selected.id).catch((err) => {
      setError(err instanceof Error ? err.message : "Failed to load watchlist");
    });
  }, [selected?.id, selected?.platform]);

  const platformHint =
    selected?.platform === "youtube"
      ? "Prefer YouTube Shorts channels for this account."
      : selected?.platform === "x"
        ? "Prefer X accounts for this owned X page."
        : selected?.platform === "tiktok"
          ? "Prefer TikTok accounts for this owned TikTok page."
          : selected?.platform === "instagram"
            ? "Prefer Instagram accounts for this owned IG page."
            : "Add sources that match this owned account’s platform.";

  const availableForPlatform = useMemo(
    () => sources.filter((s) => !watchedIds.has(s.id) && (!selected || s.platform === selected.platform)),
    [sources, watchedIds, selected],
  );

  async function addExistingSource(sourceAccountId: string) {
    if (!selected?.id) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownedAccountId: selected.id, sourceAccountId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to add");
      await loadWatchlist(selected.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add");
    } finally {
      setBusy(false);
    }
  }

  async function createAndAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!selected?.id) return;
    setBusy(true);
    setError(null);
    setLastNicheNote(null);
    try {
      const createRes = await fetch("/api/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform,
          handle,
          nicheTags: niches
            .split(",")
            .map((n) => n.trim())
            .filter(Boolean),
        }),
      });
      const createData = await createRes.json();
      if (!createRes.ok) throw new Error(createData.error ?? "Failed to create source");

      const tags = (createData.source?.nicheTags as string[] | undefined) ?? [];
      if (tags.length > 0) {
        const sampled = createData.nicheReview?.titlesSampled;
        setLastNicheNote(
          sampled != null
            ? `Niche review set: ${tags.join(" · ")} (from ${sampled} recent titles)`
            : `Niches: ${tags.join(" · ")}`,
        );
      }

      const addRes = await fetch("/api/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ownedAccountId: selected.id,
          sourceAccountId: createData.source.id,
        }),
      });
      const addData = await addRes.json();
      if (!addRes.ok) throw new Error(addData.error ?? "Failed to watch source");

      setHandle("");
      setNiches("");
      await loadSources();
      await loadWatchlist(selected.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function removeSource(sourceAccountId: string) {
    if (!selected?.id) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/watchlist?ownedAccountId=${selected.id}&sourceAccountId=${sourceAccountId}`,
        { method: "DELETE" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to remove");
      await loadWatchlist(selected.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove");
    } finally {
      setBusy(false);
    }
  }

  async function deleteSource(sourceId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sources/${sourceId}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to delete");
      await loadSources();
      if (selected?.id) await loadWatchlist(selected.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {error ? <div className="panel p-3 text-xs normal-case tracking-normal">{error}</div> : null}

      <div className="grid gap-4 min-w-0 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">
        <section className="panel p-4">
          <div className="text-[10px] muted mb-2">/SELECT OWNED</div>
          <ul className="space-y-1 text-xs">
            {accounts.map((account) => (
              <li key={account.id}>
                <button
                  type="button"
                  className="check-row w-full text-left"
                  onClick={() => setSelectedId(account.id)}
                >
                  <span className="check-box">{account.id === selected?.id ? "x" : ""}</span>
                  <span>
                    {account.platform} · {account.handle}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="panel p-4 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <div className="text-[10px] muted">
                /SOURCES FOR {selected?.handle ?? "—"}
              </div>
              <p className="text-xs normal-case tracking-normal">
                {items.length} / {MAX_SOURCES_PER_OWNED} slots used
              </p>
            </div>
          </div>

          <form
            onSubmit={createAndAdd}
            className="grid gap-2 min-w-0 sm:grid-cols-2 xl:grid-cols-[140px_1fr_1fr_auto]"
          >
            <select
              className="border border-ink bg-transparent px-2 py-2 text-xs min-w-0"
              value={platform}
              onChange={(e) => setPlatform(e.target.value as Platform)}
            >
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <input
              className="border border-ink bg-transparent px-2 py-2 text-xs normal-case tracking-normal min-w-0"
              placeholder="@sourcehandle"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              required
            />
            <input
              className="border border-ink bg-transparent px-2 py-2 text-xs normal-case tracking-normal min-w-0 sm:col-span-2 xl:col-span-1"
              placeholder="auto niches (or type override)"
              value={niches}
              onChange={(e) => setNiches(e.target.value)}
              title="Leave blank — Clipsey reviews recent titles and sets niches"
            />
            <button
              type="submit"
              className="stamp-btn w-full xl:w-auto sm:col-span-2 xl:col-span-1"
              disabled={busy || !selected}
            >
              {busy ? "/REVIEWING…" : "/ADD SOURCE"}
            </button>
          </form>
          {lastNicheNote ? (
            <p className="text-[10px] muted normal-case tracking-normal">{lastNicheNote}</p>
          ) : (
            <p className="text-[10px] muted normal-case tracking-normal">
              Leave niches blank — Clipsey peeks the channel and auto-tags it for training.
            </p>
          )}

          <ul className="space-y-2 text-xs">
            {items.map((item) => (
              <li key={item.id} className="border border-ink px-3 py-2 bg-white/35 flex justify-between gap-3">
                <div>
                  <div className="flex gap-3">
                    <span>{item.source.handle}</span>
                    <span className="muted">{item.source.platform}</span>
                  </div>
                  <div className="mt-1 muted normal-case tracking-normal">
                    {(item.source.nicheTags ?? []).join(" · ") || "no niches"}
                  </div>
                </div>
                <button
                  type="button"
                  className="ghost-btn text-[10px]"
                  disabled={busy}
                  onClick={() => void removeSource(item.sourceAccountId)}
                >
                  /REMOVE
                </button>
              </li>
            ))}
            {items.length === 0 ? (
              <li className="muted normal-case tracking-normal">No sources on this watchlist yet.</li>
            ) : null}
          </ul>

          <div>
            <div className="text-[10px] muted mb-2">
              /AVAILABLE SOURCES ({selected?.platform ?? "—"})
            </div>
            <p className="text-[10px] muted normal-case tracking-normal mb-2">
              Catalog in DB — not watching until you hit /WATCH. {platformHint}
            </p>
            <ul className="space-y-1 text-xs">
              {availableForPlatform.map((source) => (
                <li key={source.id} className="flex items-center justify-between gap-2 border border-ink/20 px-2 py-1">
                  <span className="normal-case tracking-normal">
                    {source.handle} · {source.platform}
                  </span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      className="ghost-btn text-[10px]"
                      disabled={busy || !selected}
                      onClick={() => void addExistingSource(source.id)}
                    >
                      /WATCH
                    </button>
                    <button
                      type="button"
                      className="ghost-btn text-[10px]"
                      disabled={busy}
                      onClick={() => void deleteSource(source.id)}
                    >
                      /DELETE
                    </button>
                  </div>
                </li>
              ))}
              {availableForPlatform.length === 0 ? (
                <li className="muted normal-case tracking-normal">
                  No unused {selected?.platform ?? "matching"} sources — add one with /ADD SOURCE.
                </li>
              ) : null}
            </ul>
          </div>
        </section>
      </div>
    </div>
  );
}
