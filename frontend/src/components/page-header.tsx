import type { ReactNode } from "react";
import type { Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

/** One colour per area (same idea as TIM's PageHeader): overview blue→cyan, letters violet,
 *  playground emerald, security rose, policy slate, audit amber. Full class names so Tailwind sees them. */
export const ACCENTS = {
  overview: { band: "from-sky-500/15 via-cyan-400/10 to-transparent ring-sky-500/20", tile: "from-sky-600 to-cyan-400 shadow-sky-500/25", glowA: "bg-sky-400/25", glowB: "bg-cyan-300/20" },
  letters: { band: "from-violet-500/15 via-fuchsia-400/10 to-transparent ring-violet-500/20", tile: "from-violet-600 to-fuchsia-400 shadow-violet-500/25", glowA: "bg-violet-400/25", glowB: "bg-fuchsia-300/20" },
  playground: { band: "from-emerald-500/15 via-teal-400/10 to-transparent ring-emerald-500/20", tile: "from-emerald-600 to-teal-400 shadow-emerald-500/25", glowA: "bg-emerald-400/25", glowB: "bg-teal-300/20" },
  security: { band: "from-rose-500/14 via-orange-400/8 to-transparent ring-rose-500/20", tile: "from-rose-600 to-orange-400 shadow-rose-500/25", glowA: "bg-rose-400/20", glowB: "bg-orange-300/15" },
  policy: { band: "from-slate-500/12 via-slate-400/5 to-transparent ring-slate-500/20", tile: "from-slate-700 to-slate-500 shadow-slate-500/25", glowA: "bg-slate-400/20", glowB: "bg-slate-300/15" },
  review: { band: "from-cyan-500/15 via-sky-400/10 to-transparent ring-cyan-500/20", tile: "from-cyan-600 to-sky-400 shadow-cyan-500/25", glowA: "bg-cyan-400/25", glowB: "bg-sky-300/20" },
  audit: { band: "from-amber-500/15 via-orange-400/10 to-transparent ring-amber-500/25", tile: "from-amber-500 to-orange-500 shadow-amber-500/25", glowA: "bg-amber-400/25", glowB: "bg-orange-300/20" },
} as const;
export type Accent = keyof typeof ACCENTS;

export function PageHeader({ icon: IconCmp, title, description, accent, actions, children, className }: { icon: Icon; title: ReactNode; description?: ReactNode; accent: Accent; actions?: ReactNode; children?: ReactNode; className?: string }) {
  const a = ACCENTS[accent];
  return (
    <section className={cn("relative isolate overflow-hidden rounded-(--radius-bento-inner) bg-gradient-to-br px-5 py-5 ring-1 sm:px-6 sm:py-6", a.band, className)}>
      <span aria-hidden className={cn("pointer-events-none absolute -top-20 -right-12 -z-10 size-56 rounded-full blur-3xl", a.glowA)} />
      <span aria-hidden className={cn("pointer-events-none absolute -bottom-24 left-1/3 -z-10 size-56 rounded-full blur-3xl", a.glowB)} />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-md", a.tile)}>
            <IconCmp weight="duotone" className="size-6" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
            {description && <p className="max-w-3xl text-sm text-muted-foreground">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children && <div className="mt-4">{children}</div>}
    </section>
  );
}
