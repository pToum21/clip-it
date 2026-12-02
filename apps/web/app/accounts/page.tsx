import { DashboardShell } from "@/components/dashboard-shell";
import { AccountsPanel } from "@/components/accounts-panel";

export default function AccountsPage() {
  return (
    <DashboardShell title="ACCOUNTS">
      <p className="text-xs muted normal-case tracking-normal mb-4 max-w-2xl">
        One owned account per platform to start. Data is live from Postgres.
      </p>
      <AccountsPanel />
    </DashboardShell>
  );
}
