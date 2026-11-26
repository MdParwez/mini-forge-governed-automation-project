import type { ReactNode } from "react";
import type { Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

// Colour by meaning: green good, amber waiting, red needs attention, blue/cyan information,
// violet people, slate neutral (same convention as TIM's StatTile).
export const TONES = {
  blue: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  cyan: "bg-cyan-500/15 text-cyan-600 dark:text-cyan-400",
  green: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  amber: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  red: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
  violet: "bg-violet-500/15 text-violet-600 dark:text-violet-400",
  slate: "bg-slate-500/12 text-slate-600 dark:text-slate-300",
} as const;
export type Tone = keyof typeof TONES;

/** A coloured number tile: icon, label, value, hint. Optional target and explanation below. */
export function StatTile({ label, value, hint, icon: IconCmp, tone = "blue", target, met, explain, className }: { label: ReactNode; value: ReactNode; hint?: ReactNode; icon: Icon; tone?: Tone; target?: string; met?: boolean; explain?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-3 rounded-xl bg-card px-4 py-3.5 shadow-ambient-sm ring-1 ring-foreground/10", className)}>
      <div className="flex items-center gap-3">
        <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg", TONES[tone])}>
          <IconCmp weight="duotone" className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs text-muted-foreground">{label}</span>
          <span className={cn("block text-2xl leading-tight font-semibold tabular-nums", met === false && "text-rose-600 dark:text-rose-400")}>{value}</span>
          {hint && <span className="block truncate text-xs text-muted-foreground">{hint}</span>}
        </span>
        {target && (
          <span className={cn("self-start rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset", met ? "bg-emerald-500/10 text-emerald-700 ring-emerald-600/20 dark:text-emerald-300" : "bg-muted text-muted-foreground ring-foreground/10")}>
            {met ? "✓ " : ""}target {target}
          </span>
        )}
      </div>
      {explain && <p className="border-t border-border pt-2.5 text-xs leading-relaxed text-muted-foreground">{explain}</p>}
    </div>
  );
}
