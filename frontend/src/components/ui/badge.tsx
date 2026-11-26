import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

// Colour by meaning (same convention as TIM's StatTile): green good, amber waiting/human, red attention,
// blue/cyan information, violet people, slate neutral.
const TONES = {
  green: "bg-emerald-500/12 text-emerald-700 ring-emerald-600/20 dark:text-emerald-300",
  amber: "bg-amber-500/14 text-amber-700 ring-amber-600/25 dark:text-amber-300",
  red: "bg-rose-500/12 text-rose-700 ring-rose-600/20 dark:text-rose-300",
  blue: "bg-sky-500/12 text-sky-700 ring-sky-600/20 dark:text-sky-300",
  violet: "bg-violet-500/12 text-violet-700 ring-violet-600/20 dark:text-violet-300",
  slate: "bg-slate-500/10 text-slate-600 ring-slate-500/20 dark:text-slate-300",
} as const;
export type BadgeTone = keyof typeof TONES;

export function Badge({ tone = "slate", className, ...p }: HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  return <span className={cn("inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset [&_svg]:size-3", TONES[tone], className)} {...p} />;
}

export function ToolChip({ name, className }: { name: string; className?: string }) {
  return <code className={cn("rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground/80 ring-1 ring-foreground/5", className)}>{name}</code>;
}
