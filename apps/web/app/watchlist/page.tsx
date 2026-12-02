import { DashboardShell } from "@/components/dashboard-shell";
import { WatchlistPanel } from "@/components/watchlist-panel";
import { SketchArt } from "@/components/sketch-art";

export default function WatchlistPage() {
  return (
    <DashboardShell title="WATCHLIST">
      <div className="relative overflow-hidden panel p-4 mb-4">
        <SketchArt
          piece="glyph"
          tone="ghost"
          className="absolute -left-8 -top-8 w-32 sm:w-44 rotate-[-25deg]"
        />
        <p className="relative text-xs muted normal-case tracking-normal max-w-3xl">
          Select an owned account, then attach up to 20 sources for Clipsey to watch.
        </p>
      </div>
      <WatchlistPanel />
    </DashboardShell>
  );
}
