import { DashboardShell } from "@/components/dashboard-shell";
import { ApprovalsPanel } from "@/components/approvals-panel";

export default function ApprovalsApprovedPage() {
  return (
    <DashboardShell title="APPROVED">
      <div className="space-y-3 mb-4">
        <p className="text-xs muted normal-case tracking-normal">
          Approved proposals ready to /POST LIVE, plus published history.
        </p>
      </div>
      <ApprovalsPanel mode="approved" />
    </DashboardShell>
  );
}
