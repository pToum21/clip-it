import { DashboardShell } from "@/components/dashboard-shell";
import { LivePanel } from "@/components/live-panel";

export default function LivePage() {
  return (
    <DashboardShell title="AGENT LIVE">
      <LivePanel />
    </DashboardShell>
  );
}
