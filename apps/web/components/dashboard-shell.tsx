"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandMark } from "./brand-mark";
import { SketchBackdrop } from "./sketch-art";

const NAV = [
  {
    label: "Ops",
    items: [
      { href: "/", path: "/LIVE" },
      { href: "/mentors", path: "/MENTORS" },
      { href: "/watchlist", path: "/WATCHLIST" },
      { href: "/approvals", path: "/APPROVALS" },
      { href: "/history", path: "/HISTORY" },
    ],
  },
  {
    label: "Intel",
    items: [
      { href: "/patterns", path: "/PATTERNS" },
      { href: "/metrics", path: "/METRICS" },
    ],
  },
  {
    label: "System",
    items: [
      { href: "/accounts", path: "/ACCOUNTS" },
      { href: "/risk", path: "/RISK" },
    ],
  },
] as const;

const FLAT_NAV = [
  { href: "/", path: "/LIVE" },
  { href: "/mentors", path: "/MENTORS" },
  { href: "/watchlist", path: "/WATCHLIST" },
  { href: "/approvals", path: "/APPROVALS" },
  { href: "/history", path: "/HISTORY" },
  { href: "/patterns", path: "/PATTERNS" },
  { href: "/metrics", path: "/METRICS" },
  { href: "/accounts", path: "/ACCOUNTS" },
  { href: "/risk", path: "/RISK" },
] as const;

export function DashboardShell({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  function isActive(href: string) {
    return href === "/" ? pathname === "/" : pathname.startsWith(href);
  }

  return (
    <div className="min-h-screen w-full max-w-[100vw] grid grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)]">
      {/* Desktop sidebar */}
      <aside className="hidden lg:flex lg:flex-col border-r border-ink bg-[rgba(242,240,234,0.92)]">
        <div className="p-4 border-b border-ink flex items-center justify-between gap-3">
          <BrandMark className="h-9" />
          <span className="text-[10px] mark-text flicker tracking-[0.18em]">AGENT</span>
        </div>

        <nav className="p-3 space-y-5 text-xs flex-1">
          {NAV.map((section) => (
            <div key={section.label}>
              <div className="mb-2 muted tracking-[0.2em]">/{section.label}</div>
              <ul className="space-y-1">
                {section.items.map((item) => {
                  const active = isActive(item.href);
                  return (
                    <li key={item.href}>
                      <Link href={item.href} className="check-row" data-active={active}>
                        <span className="check-box">{active ? "x" : ""}</span>
                        <span className={active ? "font-semibold" : ""}>{item.path}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="p-4 border-t border-ink text-[10px] muted">
          1 OWNED × 4 PLATFORMS
          <br />
          20 SOURCES / ACCOUNT
        </div>
      </aside>

      <div className="min-h-screen min-w-0 flex flex-col relative">
        <header className="relative z-10 border-b border-ink bg-[rgba(242,240,234,0.8)]">
          <div className="px-3 sm:px-4 py-3 flex items-start sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="lg:hidden mb-2">
                <BrandMark className="h-7 sm:h-8" />
              </div>
              <div className="text-[10px] muted tracking-[0.25em]">/DASHBOARD</div>
              <h1 className="font-display text-xl sm:text-2xl tracking-[0.08em] sm:tracking-[0.12em] scratch-in truncate">
                {title}
              </h1>
            </div>
            <div className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2 text-[10px]">
              <span className="ghost-btn hidden sm:inline-flex" data-tone="mark" data-active="true">
                INTERNAL
              </span>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  void fetch("/api/auth/logout", { method: "POST" }).then(() => {
                    window.location.href = "/login";
                  });
                }}
              >
                /LOGOUT
              </button>
            </div>
          </div>

          {/* Mobile horizontal nav — avoids tall stacked sidebar + x-scroll */}
          <nav
            className="lg:hidden border-t border-ink overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]"
            aria-label="Primary"
          >
            <ul className="flex w-max min-w-full gap-1 px-2 py-2 text-[11px]">
              {FLAT_NAV.map((item) => {
                const active = isActive(item.href);
                return (
                  <li key={item.href} className="flex-shrink-0">
                    <Link
                      href={item.href}
                      className="ghost-btn whitespace-nowrap px-2.5 py-1.5"
                      data-active={active}
                    >
                      {item.path}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        </header>

        <div className="relative flex-1 min-w-0 flex flex-col">
          <SketchBackdrop />
          <main className="relative z-10 flex-1 min-w-0 p-3 sm:p-4 md:p-6">{children}</main>
          <footer className="relative z-10 border-t border-ink px-3 sm:px-4 py-2 text-[10px] muted flex flex-wrap gap-2 justify-between bg-[rgba(242,240,234,0.75)]">
            <span>© {new Date().getFullYear()} CLIPSEY</span>
            <span className="normal-case tracking-normal">Track A + Track B learning</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
