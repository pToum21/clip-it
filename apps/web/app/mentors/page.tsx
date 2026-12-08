import { DashboardShell } from "@/components/dashboard-shell";
import { MentorsPanel } from "@/components/mentors-panel";

export default function MentorsPage() {
  return (
    <DashboardShell title="MENTORS">
      <MentorsPanel />
    </DashboardShell>
  );
}
