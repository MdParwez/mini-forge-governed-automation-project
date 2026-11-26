import { useState } from "react";
import { NavLink } from "react-router-dom";
import { CaretLeft, ChartPieSlice, Envelope, Flask, Gavel, ListChecks, ShieldWarning, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

export const NAV: { to: string; label: string; icon: Icon; hint: string }[] = [
  { to: "/dashboard", label: "Dashboard", icon: ChartPieSlice, hint: "Scorecard and how it works" },
  { to: "/letters", label: "Letters", icon: Envelope, hint: "Every letter, end to end" },
  { to: "/playground", label: "Playground", icon: Flask, hint: "Send your own letter" },
  { to: "/security", label: "Security tests", icon: ShieldWarning, hint: "Red-team attacks" },
  { to: "/policy", label: "Policy & catalogue", icon: Gavel, hint: "What the platform enforces" },
  { to: "/audit", label: "Audit log", icon: ListChecks, hint: "Every step of the latest run" },
];

const KEY = "mf-sidebar-collapsed";

/** The navy menu down the left, under the header. Collapses to icons (remembered per browser). */
export function Sidebar() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(KEY, c ? "0" : "1");
      } catch {
        /* storage blocked: keep in memory */
      }
      return !c;
    });

  return (
    <aside className={cn("relative hidden shrink-0 transition-[width] duration-300 ease-spring md:flex", collapsed ? "w-[72px]" : "w-64")}>
      <div className="flex h-full w-full flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
        <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto px-3 py-5 scrollbar-none">
          <ul className="flex flex-col gap-1.5">
            {NAV.map(({ to, label, icon: I, hint }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  title={collapsed ? label : undefined}
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-3.5 rounded-xl px-4 py-3 text-[15px] font-medium transition-colors duration-200 ease-spring",
                      collapsed && "justify-center px-0",
                      isActive ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-md shadow-black/20" : "text-sidebar-foreground/90 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <I weight={isActive ? "fill" : "regular"} className="size-5 shrink-0" />
                      {!collapsed && (
                        <span className="min-w-0">
                          <span className="block leading-tight">{label}</span>
                          <span className={cn("block truncate text-[11.5px] leading-tight font-normal", isActive ? "text-white/80" : "text-sidebar-foreground/55")}>{hint}</span>
                        </span>
                      )}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        {!collapsed && (
          <div className="border-t border-sidebar-border px-5 py-4 text-[11.5px] leading-relaxed text-sidebar-foreground/60">
            Neolytix take-home · fictional data only. The model never sees raw PHI.
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={toggle}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        className="absolute top-4 -right-3 z-10 flex size-6 items-center justify-center rounded-full border border-sidebar-border bg-sidebar text-sidebar-foreground/70 shadow-ambient-sm transition-colors hover:text-sidebar-accent-foreground"
      >
        <CaretLeft className={cn("size-3 transition-transform duration-300 ease-spring", collapsed && "rotate-180")} />
      </button>
    </aside>
  );
}

/** Same menu as a horizontal strip on small screens, where the sidebar is hidden. */
export function MobileNav() {
  return (
    <nav aria-label="Main" className="flex gap-1 overflow-x-auto bg-sidebar px-3 py-2 scrollbar-none md:hidden">
      {NAV.map(({ to, label, icon: I }) => (
        <NavLink key={to} to={to} className={({ isActive }) => cn("flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium", isActive ? "bg-sidebar-primary text-white" : "text-sidebar-foreground/85")}>
          <I className="size-4" /> {label}
        </NavLink>
      ))}
    </nav>
  );
}
