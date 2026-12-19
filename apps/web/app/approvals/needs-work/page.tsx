import { DashboardShell } from "@/components/dashboard-shell";
import { ApprovalsPanel } from "@/components/approvals-panel";

export default function ApprovalsNeedsWorkPage() {
  return (
    <DashboardShell title="NEEDS WORK">
      <div className="space-y-3 mb-4">
        <p className="text-xs muted normal-case tracking-normal">
          Close drafts that were not approved. Each note says what was good and why it still
          missed, so later proposes can learn both.
        </p>
      </div>
      <ApprovalsPanel mode="needs_work" />
    </DashboardShell>
  );
}
