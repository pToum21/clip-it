import { DashboardShell } from "@/components/dashboard-shell";
import { KnowledgePanel } from "@/components/knowledge-panel";
import { SketchArt } from "@/components/sketch-art";

export default function KnowledgePage() {
  return (
    <DashboardShell title="KNOWLEDGE">
      <div className="relative overflow-hidden panel p-4 mb-4">
        <SketchArt
          piece="glyph"
          tone="ghost"
          className="absolute -right-6 -top-10 w-28 sm:w-36 rotate-[18deg]"
        />
        <p className="relative text-xs muted normal-case tracking-normal max-w-3xl">
          What Clipsey is learning from your mentors — each particle is a saved post, reply,
          quote, or repost. Click one to read the text, why-tag, and mentor.
        </p>
      </div>
      <KnowledgePanel />
    </DashboardShell>
  );
}
