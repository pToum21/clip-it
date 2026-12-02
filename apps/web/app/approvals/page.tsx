import { DashboardShell } from "@/components/dashboard-shell";
import { ApprovalsPanel } from "@/components/approvals-panel";

export default function ApprovalsPage() {
  return (
    <DashboardShell title="APPROVALS">
      <ApprovalsPanel />
    </DashboardShell>
  );
}
