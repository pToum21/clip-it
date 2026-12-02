"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandMark } from "./brand-mark";

const NAV = [
  {
    label: "Ops",
    items: [
      { href: "/", path: "/LIVE" },
      { href: "/approvals", path: "/APPROVALS" },
      { href: "/history", path: "/HISTORY" },
      { href: "/watchlist", path: "/WATCHLIST" },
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

export function DashboardShell({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-[240px_1fr]">
      <aside className="border-b lg:border-b-0 lg:border-r border-ink bg-[rgba(242,240,234,0.92)]">
        <div className="p-4 border-b border-ink flex items-center justify-between gap-3">
          <BrandMark />
          <span className="text-[10px] muted flicker">AGENT</span>
        </div>

        <nav className="p-3 space-y-5 text-xs">
          {NAV.map((section) => (
            <div key={section.label}>
              <div className="mb-2 muted tracking-[0.2em]">/{section.label}</div>
              <ul className="space-y-1">
                {section.items.map((item) => {
                  const active =
                    item.href === "/"
                      ? pathname === "/"
                      : pathname.startsWith(item.href);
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

      <div className="min-h-screen flex flex-col">
        <header className="border-b border-ink px-4 py-3 flex items-center justify-between gap-4 bg-[rgba(242,240,234,0.8)]">
          <div>
            <div className="text-[10px] muted tracking-[0.25em]">/DASHBOARD</div>
            <h1 className="font-display text-2xl tracking-[0.12em] scratch-in">{title}</h1>
          </div>
          <div className="flex items-center gap-2 text-[10px]">
            <span className="ghost-btn" data-active="true">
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
        </header>

        <main className="flex-1 p-4 md:p-6">{children}</main>

        <footer className="border-t border-ink px-4 py-2 text-[10px] muted flex justify-between">
          <span>© {new Date().getFullYear()} CLIPSEY</span>
          <span>TRACK A + TRACK B LEARNING</span>
        </footer>
      </div>
    </div>
  );
}
