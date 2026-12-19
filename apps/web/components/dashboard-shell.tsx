"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandMark } from "./brand-mark";
import { SketchBackdrop } from "./sketch-art";

type NavChild = { href: string; path: string };
type NavItem = { href: string; path: string; children?: readonly NavChild[] };

/** V2 — observe + KB action queue (manual post gate). */
const NAV: readonly { label: string; items: readonly NavItem[] }[] = [
  {
    label: "Phase 1",
    items: [
      { href: "/", path: "/MENTORS" },
      { href: "/knowledge", path: "/KNOWLEDGE" },
      {
        href: "/approvals",
        path: "/QUEUE",
        children: [
          { href: "/approvals/approved", path: "/APPROVED" },
          { href: "/approvals/rejected", path: "/REJECTED" },
          { href: "/approvals/needs-work", path: "/NEEDS WORK" },
        ],
      },
      { href: "/watchlist", path: "/WATCHLIST" },
      { href: "/accounts", path: "/ACCOUNTS" },
    ],
  },
] as const;

const FLAT_NAV = [
  { href: "/", path: "/MENTORS" },
  { href: "/knowledge", path: "/KNOWLEDGE" },
  { href: "/approvals", path: "/QUEUE" },
  { href: "/watchlist", path: "/WATCHLIST" },
  { href: "/accounts", path: "/ACCOUNTS" },
] as const;

function pathActive(pathname: string, href: string, exact = false) {
  if (href === "/") return pathname === "/";
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function DashboardShell({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen relative">
      <SketchBackdrop />
      <div className="relative mx-auto max-w-6xl px-4 py-6 lg:px-8 lg:py-8">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <BrandMark href="/" />
            <div>
              <div className="text-[10px] muted tracking-[0.2em]">CLIPSEY V2 · X MENTOR OBSERVE</div>
              <h1 className="font-display text-2xl tracking-[0.12em]">{title}</h1>
            </div>
          </div>
          <nav className="hidden lg:flex flex-wrap gap-2">
            {FLAT_NAV.map((item) => {
              const active = pathActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="ghost-btn text-[10px]"
                  data-active={active ? "true" : undefined}
                >
                  {item.path}
                </Link>
              );
            })}
          </nav>
        </header>

        <div className="grid gap-6 lg:grid-cols-[200px_1fr]">
          <aside className="hidden lg:block space-y-6">
            {NAV.map((section) => (
              <div key={section.label}>
                <div className="text-[10px] muted mb-2 tracking-[0.18em]">/{section.label}</div>
                <ul className="space-y-1">
                  {section.items.map((item) => {
                    const underQueue =
                      item.href === "/approvals" && pathActive(pathname, "/approvals");
                    const parentActive =
                      item.href === "/approvals"
                        ? pathname === "/approvals"
                        : pathActive(pathname, item.href);
                    const showChildren = Boolean(item.children && underQueue);
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          className="check-row"
                          data-active={underQueue || parentActive}
                        >
                          <span className="check-box">
                            {underQueue || parentActive ? "x" : ""}
                          </span>
                          <span>{item.path}</span>
                        </Link>
                        {showChildren ? (
                          <ul className="mt-1 ml-4 space-y-1 border-l border-ink/15 pl-2">
                            {item.children!.map((child) => {
                              const childIsActive = pathActive(pathname, child.href, true);
                              return (
                                <li key={child.href}>
                                  <Link
                                    href={child.href}
                                    className="check-row"
                                    data-active={childIsActive}
                                  >
                                    <span className="check-box">{childIsActive ? "x" : ""}</span>
                                    <span className="text-[11px]">{child.path}</span>
                                  </Link>
                                </li>
                              );
                            })}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </aside>

          <main className="min-w-0">{children}</main>
        </div>

        <nav className="lg:hidden fixed bottom-0 inset-x-0 border-t border-ink/30 bg-[var(--paper)]/95 backdrop-blur px-2 py-2 z-40">
          <div className="flex justify-around gap-1">
            {FLAT_NAV.map((item) => {
              const active = pathActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="ghost-btn text-[9px] px-2"
                  data-active={active ? "true" : undefined}
                >
                  {item.path}
                </Link>
              );
            })}
          </div>
        </nav>
        <div className="h-16 lg:hidden" aria-hidden />
      </div>
    </div>
  );
}
