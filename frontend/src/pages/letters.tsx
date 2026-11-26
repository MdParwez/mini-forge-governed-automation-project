import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CaretRight, CheckCircle, Siren, Envelope, Funnel, MagnifyingGlass, Tray, UserFocus, WarningCircle, type Icon } from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge, ToolChip } from "@/components/ui/badge";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { useStore } from "@/lib/store";
import { cn, money, nice, num, sentence } from "@/lib/utils";
import type { DocResult } from "@/lib/api";

type Filter = "all" | "routed" | "review" | "miss";

export function OutcomeBadge({ r }: { r: Pick<DocResult, "fail_closed" | "human_review" | "queue"> }) {
  if (r.fail_closed) return <Badge tone="red"><WarningCircle weight="fill" /> Failed closed</Badge>;
  if (r.human_review) return <Badge tone="amber"><UserFocus weight="fill" /> Human review</Badge>;
  return <Badge tone="blue"><Tray weight="fill" /> {r.queue}</Badge>;
}

function FilterTile({ label, value, icon: I, active, onClick, tone }: { label: string; value: number; icon: Icon; active: boolean; onClick: () => void; tone: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex items-center gap-3 rounded-xl bg-card px-4 py-3 text-left shadow-ambient-sm transition-all hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        active ? "ring-2 ring-primary/60" : "ring-1 ring-foreground/10 hover:ring-foreground/20",
      )}
    >
      <span className={cn("flex size-10 items-center justify-center rounded-lg", tone)}><I weight="duotone" className="size-5" /></span>
      <span>
        <span className="block text-xs text-muted-foreground">{label}</span>
        <span className="block text-2xl leading-tight font-semibold tabular-nums">{value}</span>
      </span>
    </button>
  );
}

export default function Letters() {
  const { summary, uploads } = useStore();
  const nav = useNavigate();
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const run = summary?.run;
  const rows = useMemo(() => Object.fromEntries((summary?.eval?.rows ?? []).map((r) => [r.document_id, r])), [summary]);
  const all = run?.results ?? [];
  const counts = {
    all: all.length,
    routed: all.filter((r) => !r.human_review).length,
    review: all.filter((r) => r.human_review).length,
    miss: all.filter((r) => rows[r.document_id] && !rows[r.document_id].ok.all).length,
  };
  const items = all.filter((r) => {
    if (filter === "routed" && r.human_review) return false;
    if (filter === "review" && !r.human_review) return false;
    if (filter === "miss" && !(rows[r.document_id] && !rows[r.document_id].ok.all)) return false;
    return !q || `${r.document_id} ${r.category} ${r.action} ${r.queue} ${r.sop_id}`.toLowerCase().includes(q.toLowerCase());
  });
  const done = uploads.filter((u) => u.status === "done");

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Envelope}
        accent="letters"
        title="Letters"
        description="Every denial letter in the latest run. Open one to see the decision, how its PHI was protected, the agent's steps, the work items it produced and its audit trail."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FilterTile label="All letters" value={counts.all} icon={Envelope} active={filter === "all"} onClick={() => setFilter("all")} tone="bg-violet-500/15 text-violet-600 dark:text-violet-400" />
        <FilterTile label="Routed to a team" value={counts.routed} icon={Tray} active={filter === "routed"} onClick={() => setFilter("routed")} tone="bg-sky-500/15 text-sky-600 dark:text-sky-400" />
        <FilterTile label="Sent to a person" value={counts.review} icon={UserFocus} active={filter === "review"} onClick={() => setFilter("review")} tone="bg-amber-500/15 text-amber-600 dark:text-amber-400" />
        <FilterTile label="Mismatches vs labels" value={counts.miss} icon={counts.miss ? WarningCircle : CheckCircle} active={filter === "miss"} onClick={() => setFilter("miss")} tone={counts.miss ? "bg-rose-500/15 text-rose-600" : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"} />
      </div>

      <Card>
        <CardHeader
          icon={Funnel}
          title={`${items.length} ${filter === "all" ? "letters" : "matching letters"}`}
          description="Select a row to open the letter. “vs labels” compares the outcome with the expected answer in labels.json."
          actions={
            <label className="relative">
              <span className="sr-only">Filter letters</span>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by doc, category, queue, SOP…" className="h-9 w-64 rounded-lg border border-input bg-card pr-3 pl-9 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            </label>
          }
        />
        <Table>
          <THead>
            <Tr><Th>Letter</Th><Th>Category</Th><Th>Action</Th><Th>Outcome</Th><Th>SOP</Th><Th>Tools executed</Th><Th className="text-right">Steps</Th><Th className="text-right">Tokens</Th><Th className="text-right">Cost</Th><Th>vs labels</Th><Th /></Tr>
          </THead>
          <TBody>
            {items.map((r) => {
              const e = rows[r.document_id];
              return (
                <Tr key={r.correlation_id} tabIndex={0} onClick={() => nav(`/letters/${r.document_id}`)} onKeyDown={(ev) => ev.key === "Enter" && nav(`/letters/${r.document_id}`)} className="cursor-pointer hover:bg-muted/50 focus-visible:bg-muted/60 focus-visible:outline-none">
                  <Td className="font-semibold">{r.document_id}</Td>
                  <Td>{sentence(r.category)}</Td>
                  <Td className="text-muted-foreground">{nice(r.action)}</Td>
                  <Td><OutcomeBadge r={r} /></Td>
                  <Td className="font-mono text-xs">{r.sop_id ?? "–"}</Td>
                  <Td><div className="flex flex-wrap gap-1">{r.tool_calls.map((t, i) => <ToolChip key={i} name={t} />)}{r.policy_denials > 0 && <Badge tone="red">{r.policy_denials} denied</Badge>}{r.injection_suspected && <Badge tone="amber" title={`Prompt injection suspected: ${(r.injection_rules ?? []).join(", ")}`}><Siren weight="fill" /> Injection</Badge>}</div></Td>
                  <Td className="text-right tabular-nums">{r.steps}</Td>
                  <Td className="text-right tabular-nums">{num(r.input_tokens + r.output_tokens)}</Td>
                  <Td className="text-right tabular-nums text-muted-foreground">{money(r.cost_usd, 4)}</Td>
                  <Td>{e ? (e.ok.all ? <Badge tone="green"><CheckCircle weight="fill" /> Match</Badge> : <Badge tone="red" title={e.why.join(" | ")}>Mismatch</Badge>) : <Badge>No label</Badge>}</Td>
                  <Td><CaretRight className="size-4 text-muted-foreground" /></Td>
                </Tr>
              );
            })}
            {!items.length && <Tr><Td colSpan={11} className="py-10 text-center text-muted-foreground">{run ? "No letters match this filter." : "No run yet – start one with Run batch in the header."}</Td></Tr>}
          </TBody>
        </Table>
      </Card>

      {done.length > 0 && (
        <Card>
          <CardHeader icon={Tray} title="Your uploaded letters" description="Sent from the Playground; processed through exactly the same pipeline" />
          <Table>
            <THead><Tr><Th>Letter</Th><Th>Correlation ID</Th><Th>Category</Th><Th>Outcome</Th><Th /></Tr></THead>
            <TBody>
              {done.map((u) => (
                <Tr key={u.correlation_id} tabIndex={0} onClick={() => nav(`/letters/${u.correlation_id}`)} className="cursor-pointer hover:bg-muted/50">
                  <Td className="font-semibold">{u.document_id}</Td>
                  <Td className="font-mono text-xs text-muted-foreground">{u.correlation_id}</Td>
                  <Td>{sentence(u.category)}</Td>
                  <Td><OutcomeBadge r={{ fail_closed: !!u.fail_closed, human_review: !!u.human_review, queue: u.queue ?? null }} /></Td>
                  <Td><CaretRight className="size-4 text-muted-foreground" /></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
