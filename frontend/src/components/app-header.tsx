import { useMemo, useRef, useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { MagnifyingGlass, Play, ShieldCheck, CircleNotch, SignOut, UserGear, Eye, Sun, Moon, Desktop } from "@phosphor-icons/react";
import { applyTheme, getTheme, type Theme } from "@/lib/theme";
import { useStore } from "@/lib/store";
import { cn, nice } from "@/lib/utils";

/** Letter search: jump to any letter of the latest run or an upload (Ctrl/Cmd K or "/"). */
function LetterSearch() {
  const { summary, uploads } = useStore();
  const nav = useNavigate();
  const ref = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const hits = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    const runHits = (summary?.run?.results ?? []).map((r) => ({ key: r.document_id, label: r.document_id, detail: `${nice(r.category)} · ${r.queue ?? ""}` }));
    const upHits = uploads.filter((u) => u.status === "done").map((u) => ({ key: u.correlation_id, label: u.document_id, detail: `upload · ${nice(u.category)}` }));
    return [...runHits, ...upHits].filter((h) => `${h.label} ${h.detail}`.toLowerCase().includes(t)).slice(0, 8);
  }, [q, summary, uploads]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
      if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const go = (key: string) => {
    setQ("");
    setOpen(false);
    ref.current?.blur();
    nav(`/letters/${encodeURIComponent(key)}`);
  };

  return (
    <div className="relative w-full max-w-sm">
      <input
        ref={ref}
        type="search"
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-label="Search letters"
        placeholder="Search letters, categories, queues…"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setActive((i) => Math.min(i + 1, hits.length - 1));
          else if (e.key === "ArrowUp") setActive((i) => Math.max(i - 1, 0));
          else if (e.key === "Enter" && hits[active]) go(hits[active].key);
          else if (e.key === "Escape") e.currentTarget.blur();
        }}
        className="h-10 w-full rounded-full border border-white/10 bg-white/10 pr-11 pl-5 text-sm text-white outline-none placeholder:text-white/70 transition-colors hover:bg-white/15 focus:border-white/30 focus:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/40 [&::-webkit-search-cancel-button]:hidden"
      />
      <MagnifyingGlass className="pointer-events-none absolute top-1/2 right-4 size-5 -translate-y-1/2 text-white/85" aria-hidden />
      {open && q.trim() && (
        <div role="listbox" className="absolute inset-x-0 top-full z-50 mt-2 rounded-xl bg-popover p-1.5 text-popover-foreground shadow-ambient-md ring-1 ring-foreground/10">
          {hits.length === 0 ? (
            <p className="px-3 py-4 text-center text-sm text-muted-foreground">No letter matches “{q.trim()}”</p>
          ) : (
            hits.map((h, i) => (
              <div
                key={h.key}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  go(h.key);
                }}
                onMouseEnter={() => setActive(i)}
                className={cn("flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2", i === active && "bg-muted")}
              >
                <span className="text-sm font-medium">{h.label}</span>
                <span className="truncate text-xs text-muted-foreground">{h.detail}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>(getTheme);
  const next: Record<Theme, Theme> = { system: "light", light: "dark", dark: "system" };
  const Icon = theme === "light" ? Sun : theme === "dark" ? Moon : Desktop;
  return (
    <button
      type="button"
      onClick={() => {
        const t = next[theme];
        setTheme(t);
        applyTheme(t);
      }}
      aria-label={`Theme: ${theme}. Switch to ${next[theme]}`}
      title={`Theme: ${theme} (click for ${next[theme]})`}
      className="grid size-10 place-items-center rounded-full text-white/90 transition-colors hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none"
    >
      <Icon weight="duotone" className="size-5" />
    </button>
  );
}

export function AppHeader() {
  const { summary, running, startRun, runStatus, auth, canOperate, signOut } = useStore();
  const st = summary?.settings;
  return (
    <header
      className="relative z-30 flex h-16 shrink-0 items-center gap-3 px-4 text-white sm:gap-5 sm:px-6"
      style={{ background: "linear-gradient(100deg, oklch(0.24 0.08 262) 0%, oklch(0.3 0.12 262) 55%, oklch(0.4 0.15 258) 100%)" }}
    >
      <a href="#/dashboard" className="flex shrink-0 items-center gap-3 focus-visible:outline-none" aria-label="Mini-Forge home">
        <span className="grid size-9 place-items-center rounded-xl bg-white/15 ring-1 ring-white/20">
          <ShieldCheck weight="duotone" className="size-6" />
        </span>
        <span className="hidden sm:block">
          <span className="block text-xl leading-tight font-semibold">Mini-Forge</span>
          <span className="block text-xs leading-tight text-white/85">PHI-safe denial triage</span>
        </span>
      </a>
      <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2 sm:gap-3">
        <div className="hidden min-w-0 flex-1 justify-end md:flex">
          <LetterSearch />
        </div>
        {st && (
          <span className="hidden items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-xs ring-1 ring-white/15 lg:inline-flex" title="Model used by the next run (set in .env)">
            <span className={cn("size-2 rounded-full", st.provider === "mock" ? "bg-amber-300" : "bg-emerald-300")} />
            <span className="text-white/80">Model</span>
            <span className="font-semibold">{st.model}</span>
          </span>
        )}
        <button
          type="button"
          onClick={startRun}
          disabled={running || !canOperate}
          title={canOperate ? "Process all 12 letters" : "Needs the operator role"}
          className="inline-flex h-10 items-center gap-2 rounded-full bg-white px-4 text-sm font-semibold text-[oklch(0.3_0.1_262)] shadow-ambient-sm transition-all hover:-translate-y-px hover:bg-white/95 focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none disabled:translate-y-0 disabled:opacity-80"
        >
          {running ? <CircleNotch className="size-4 animate-spin" /> : <Play weight="fill" className="size-4" />}
          {running ? `Running ${runStatus.done ?? 0}/${runStatus.total ?? 12}` : "Run batch"}
        </button>
        <ThemeSwitch />
        {auth?.mode === "token" && (
          <span className="inline-flex items-center gap-1 rounded-full bg-white/10 py-1 pr-1 pl-3 text-xs ring-1 ring-white/15">
            {auth.role === "operator" ? <UserGear weight="duotone" className="size-4" /> : <Eye weight="duotone" className="size-4" />}
            <span className="font-semibold capitalize">{auth.role}</span>
            <button type="button" onClick={signOut} aria-label="Sign out" title="Sign out" className="ml-1 grid size-7 place-items-center rounded-full text-white/85 hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none">
              <SignOut className="size-4" />
            </button>
          </span>
        )}
      </div>
    </header>
  );
}
