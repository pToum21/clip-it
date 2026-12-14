import { DashboardShell } from "@/components/dashboard-shell";
import { ApprovalsPanel } from "@/components/approvals-panel";

export default function ApprovalsPage() {
  return (
    <DashboardShell title="QUEUE">
      <div className="space-y-3 mb-4">
        <p className="text-xs muted normal-case tracking-normal">
          Pending proposals awaiting /APPROVE or /REJECT. Approved and rejected live under the
          Queue subpages.
        </p>
      </div>
      <ApprovalsPanel mode="queue" />
    </DashboardShell>
  );
}
