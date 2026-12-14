import { DashboardShell } from "@/components/dashboard-shell";
import { ApprovalsPanel } from "@/components/approvals-panel";

export default function ApprovalsRejectedPage() {
  return (
    <DashboardShell title="REJECTED">
      <div className="space-y-3 mb-4">
        <p className="text-xs muted normal-case tracking-normal">
          Rejected proposals and why notes — these teach the persona brief for later proposes.
        </p>
      </div>
      <ApprovalsPanel mode="rejected" />
    </DashboardShell>
  );
}
