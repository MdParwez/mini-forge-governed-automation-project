import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowClockwise, CircleNotch, LinkSimple, ListChecks, MagnifyingGlass, SealCheck, SealWarning } from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { api, type AuditEvent, type ChainStatus } from "@/lib/api";
import { Tokenized } from "@/lib/phi";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const GROUPS: Record<string, string[]> = {
  "PHI": ["tokenize", "fail_closed", "detokenize", "gateway_blocked", "consent_revoked"],
  "Model": ["model_call", "model_error", "budget_exceeded"],
  "Policy": ["policy_decision", "tool_denied", "tool_rejected"],
  "Security": ["injection_suspected", "tool_denied", "gateway_blocked", "fail_closed", "access_denied"],
  "Tools & output": ["tool_requested", "tool_call", "output"],
  "Lifecycle": ["run_started", "document_received", "facts_extracted", "fail_safe", "run_completed", "run_finished"],
};
const BAD = new Set(["injection_suspected", "access_denied", "tool_denied", "fail_closed", "model_error", "budget_exceeded", "gateway_blocked", "fail_safe"]);

export default function Audit() {
  const { summary } = useStore();
  const [events, setEvents] = useState<(AuditEvent & { document_id?: string; correlation_id?: string })[]>([]);
  const [group, setGroup] = useState<string>("all");
  const [q, setQ] = useState("");
  const runId = summary?.run?.run_id;
  const [chain, setChain] = useState<ChainStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const verify = async () => {
    setChecking(true);
    try {
      setChain(await api<ChainStatus>("/api/audit/verify"));
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    verify();
  }, [runId]);
  useEffect(() => {
    if (runId) api<AuditEvent[]>(`/api/audit?run_id=${encodeURIComponent(runId)}`).then(setEvents).catch(() => setEvents([]));
  }, [runId]);
  const shown = useMemo(
    () =>
      events.filter((e) => (group === "all" || GROUPS[group].includes(e.event)) && (!q || JSON.stringify(e).toLowerCase().includes(q.toLowerCase()))),
    [events, group, q],
  );
  return (
    <div className="space-y-5">
      <PageHeader
        icon={ListChecks}
        accent="audit"
        title="Audit log"
        description={<>Every step of the latest run from <code className="font-mono text-xs">logs/audit.jsonl</code>: tokenization, model calls, policy decisions, tool calls and outputs, each tied to a correlation ID. Entries hold tokens and field names – never raw PHI.</>}
      />
      <Card>
        <CardHeader
          icon={LinkSimple}
          title="Tamper evidence"
          description="Each entry stores the previous entry's hash and its own HMAC-SHA256, so editing, deleting, inserting or reordering any line breaks the chain from that point."
          actions={<Button size="sm" variant="outline" onClick={verify} disabled={checking}>{checking ? <CircleNotch className="animate-spin" /> : <ArrowClockwise />} Verify now</Button>}
        />
        <CardContent>
          {chain ? (
            <div className={cn("flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 ring-1", chain.ok ? "bg-emerald-500/8 ring-emerald-600/20" : "bg-rose-500/10 ring-rose-600/25")}>
              {chain.ok ? <SealCheck weight="fill" className="size-7 text-emerald-600" /> : <SealWarning weight="fill" className="size-7 text-rose-600" />}
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{chain.ok ? `Chain intact – all ${chain.entries.toLocaleString()} entries verified` : `Chain broken at line ${chain.broken_at_line}`}</p>
                <p className="truncate text-xs text-muted-foreground">{chain.ok ? <>Head hash <code className="font-mono">{chain.head_hash}</code></> : chain.reason}</p>
              </div>
              <span className="text-xs text-muted-foreground">CLI: <code className="font-mono">python scripts/verify_audit.py --demo</code> tampers with a copy to show detection</span>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Checking…</p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader
          title={`${shown.length.toLocaleString()} of ${events.length.toLocaleString()} entries`}
          description={runId ? <>Run <code className="font-mono text-xs">{runId}</code></> : "No run yet"}
          actions={
            <label className="relative">
              <span className="sr-only">Search entries</span>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search doc, tool, token…" className="h-9 w-60 rounded-lg border border-input bg-card pr-3 pl-9 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            </label>
          }
        />
        <div className="flex flex-wrap gap-1.5 border-b border-border px-5 py-3">
          {["all", ...Object.keys(GROUPS)].map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGroup(g)}
              aria-pressed={group === g}
              className={cn("rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors", group === g ? "bg-foreground text-background ring-foreground" : "bg-card text-muted-foreground ring-foreground/10 hover:text-foreground")}
            >
              {g === "all" ? "All events" : g}
            </button>
          ))}
        </div>
        <Table>
          <THead><Tr><Th>Time (UTC)</Th><Th>Letter</Th><Th>Event</Th><Th>Details</Th></Tr></THead>
          <TBody>
            {shown.slice(0, 500).map((e, i) => {
              const { ts, event, run_id: _r, correlation_id: _c, seq: _s, prev_hash: _p, hash: _h, document_id, ...rest } = e;
              return (
                <Tr key={i}>
                  <Td className="align-top font-mono text-xs whitespace-nowrap text-muted-foreground">{ts.slice(11, 23)}</Td>
                  <Td className="align-top whitespace-nowrap">{document_id ? <Link className="font-medium text-primary hover:underline" to={`/letters/${document_id}`}>{document_id}</Link> : <span className="text-muted-foreground">run</span>}</Td>
                  <Td className="align-top"><Badge tone={BAD.has(event) || rest.decision === "deny" ? "red" : event === "policy_decision" ? "green" : "slate"}>{event}</Badge></Td>
                  <Td className="font-mono text-[11.5px] break-all text-muted-foreground"><Tokenized text={JSON.stringify(rest)} /></Td>
                </Tr>
              );
            })}
            {!shown.length && <Tr><Td colSpan={4} className="py-10 text-center text-muted-foreground">No entries.</Td></Tr>}
          </TBody>
        </Table>
        {shown.length > 500 && <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">Showing the first 500 – narrow with a filter or search.</p>}
      </Card>
    </div>
  );
}
