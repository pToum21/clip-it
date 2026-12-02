import { DashboardShell } from "@/components/dashboard-shell";
import { MetricsPanel } from "@/components/metrics-panel";

export default function MetricsPage() {
  return (
    <DashboardShell title="METRICS">
      <MetricsPanel />
    </DashboardShell>
  );
}
