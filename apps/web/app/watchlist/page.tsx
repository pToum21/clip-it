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
          Attach up to 10 X mentors under @Throwseidon. Phase 1 only observes — nothing posts.
        </p>
      </div>
      <WatchlistPanel />
    </DashboardShell>
  );
}
