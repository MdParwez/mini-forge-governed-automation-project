import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...p }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-xl bg-card text-card-foreground shadow-ambient-sm ring-1 ring-foreground/10", className)} {...p} />;
}

export function CardHeader({ title, description, icon: Icon, actions, className }: { title: ReactNode; description?: ReactNode; icon?: React.ElementType; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-start gap-3 border-b border-border px-5 py-4", className)}>
      {Icon && (
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon weight="duotone" className="size-[18px]" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] leading-6 font-semibold">{title}</h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function CardContent({ className, ...p }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-5 py-4", className)} {...p} />;
}
