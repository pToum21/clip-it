import { DashboardShell } from "@/components/dashboard-shell";
import { HistoryPanel } from "@/components/history-panel";

export default function HistoryPage() {
  return (
    <DashboardShell title="HISTORY">
      <HistoryPanel />
    </DashboardShell>
  );
}
