import { DashboardShell } from "@/components/dashboard-shell";
import { AccountsPanel } from "@/components/accounts-panel";
import { SketchArt } from "@/components/sketch-art";

export default function AccountsPage() {
  return (
    <DashboardShell title="ACCOUNTS">
      <div className="relative overflow-hidden panel p-4 mb-4">
        <SketchArt
          piece="cloud"
          tone="ghost"
          className="absolute -right-10 -top-12 w-48 sm:w-64 cloud-drift"
        />
        <p className="relative text-xs muted normal-case tracking-normal max-w-2xl">
          One owned account per platform to start. Data is live from Postgres.
        </p>
      </div>
      <AccountsPanel />
    </DashboardShell>
  );
}
