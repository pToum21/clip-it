import { DashboardShell } from "@/components/dashboard-shell";
import { PatternsPanel } from "@/components/patterns-panel";

export default function PatternsPage() {
  return (
    <DashboardShell title="PATTERNS">
      <PatternsPanel />
    </DashboardShell>
  );
}
