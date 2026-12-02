import { DashboardShell } from "@/components/dashboard-shell";
import { SketchArt } from "@/components/sketch-art";

export default function RiskPage() {
  return (
    <DashboardShell title="RISK">
      <section className="panel p-4 mb-4 relative overflow-hidden">
        <SketchArt
          tone="ghost"
          className="absolute -right-8 -top-10 w-36 sm:w-48 rotate-[12deg]"
        />
        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[10px] muted">/KILL SWITCH</div>
            <p className="text-sm normal-case tracking-normal">
              Pause all worker queues. Safe default while scaffolding.
            </p>
          </div>
          <button type="button" className="stamp-btn-mark">
            /ENGAGE KILL
          </button>
        </div>
      </section>
      <section className="panel p-4 text-xs space-y-2">
        <div className="check-row">
          <span className="check-box">x</span>
          <span>Approve-before-publish enforced</span>
        </div>
        <div className="check-row">
          <span className="check-box">x</span>
          <span>Max 20 sources per owned account</span>
        </div>
        <div className="check-row">
          <span className="check-box" />
          <span>Dedupe fingerprinting (pending media pipeline)</span>
        </div>
      </section>
    </DashboardShell>
  );
}
