import { DashboardShell } from "@/components/dashboard-shell";
import { WatchlistPanel } from "@/components/watchlist-panel";

export default function WatchlistPage() {
  return (
    <DashboardShell title="WATCHLIST">
      <p className="text-xs muted normal-case tracking-normal mb-4 max-w-3xl">
        Select an owned account, then attach up to 20 sources for Clipsey to watch.
      </p>
      <WatchlistPanel />
    </DashboardShell>
  );
}
