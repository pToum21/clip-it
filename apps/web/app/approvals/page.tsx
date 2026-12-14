import { DashboardShell } from "@/components/dashboard-shell";
import { ApprovalsPanel } from "@/components/approvals-panel";

export default function ApprovalsPage() {
  return (
    <DashboardShell title="QUEUE">
      <div className="space-y-3 mb-4">
        <p className="text-xs muted normal-case tracking-normal">
          KB-driven action proposals. Review, edit, then /POST LIVE — testing gate before
          autopilot.
        </p>
      </div>
      <ApprovalsPanel />
    </DashboardShell>
  );
}
