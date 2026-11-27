import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import {
  ArrowLeft, CheckCircle, SealCheck, SealWarning, UserCheck, Envelope, Gavel, Info, Key, Robot, Scroll, Trash, Tray, Warning, WarningCircle, XCircle, Detective,
} from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge, ToolChip } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { api, type AuditEvent, type EvalRow, type Revoke, type Trace } from "@/lib/api";
import { HighlightPHI, Legend, PHI_FIELDS, Tokenized, fieldLabel } from "@/lib/phi";
import { QUEUE_HELP } from "@/lib/copy";
import { useStore } from "@/lib/store";
import { cn, money, nice, num, sentence, time } from "@/lib/utils";
import { OutcomeBadge } from "./letters";

type TabKey = "summary" | "phi" | "steps" | "outbox" | "audit";

function Callout({ tone, children }: { tone: "ok" | "warn" | "bad" | "info"; children: React.ReactNode }) {
  const map = {
    ok: ["bg-emerald-500/10 ring-emerald-600/20", CheckCircle, "text-emerald-600"],
    warn: ["bg-amber-500/10 ring-amber-600/25", Warning, "text-amber-600"],
    bad: ["bg-rose-500/10 ring-rose-600/20", WarningCircle, "text-rose-600"],
    info: ["bg-sky-500/8 ring-sky-600/20", Info, "text-sky-600"],
  } as const;
  const [cls, I, ic] = map[tone];
  return (
    <div className={cn("flex gap-3 rounded-xl px-4 py-3 text-sm leading-relaxed ring-1 ring-inset", cls)}>
      <I weight="fill" className={cn("mt-0.5 size-5 shrink-0", ic)} />
      <div>{children}</div>
    </div>
  );
}

// ------------------------------------------------------------------ plain-English journey from the audit log
type J = { tone: "ok" | "bad" | "warn" | "info"; title: string; detail?: string; ts: string };
function journey(audit: AuditEvent[]): J[] {
  const out: J[] = [];
  for (const e of audit) {
    const ts = time(e.ts);
    const push = (tone: J["tone"], title: string, detail?: string) => out.push({ tone, title, detail, ts });
    switch (e.event) {
      case "document_received": push("info", "Letter received", `${num(e.chars)} characters, handled by agent ${e.agent}.`); break;
      case "tokenize": push(e.residual_check === "pass" ? "ok" : "bad", `${e.token_count} PHI values replaced with tokens`, `Detectors: ${e.detectors.join(", ")}. Independent safety re-check: ${e.residual_check}.`); break;
      case "facts_extracted": push("info", "Facts read by code, not by the model", `Billed amount ${e.billed_amount != null ? "$" + num(e.billed_amount) : "unreadable"} · reason code ${e.carc ?? "not stated"} · readability ${Math.round(e.readability * 100)}%.`); break;
      case "fail_closed": push("bad", "Failed closed – never sent to the model", (e.reasons ?? []).join("; ")); break;
      case "model_call": push("info", `Model step ${e.step}: asks for ${e.tool_calls.join(", ") || "nothing (finished)"}`, `${num(e.input_tokens)} in / ${num(e.output_tokens)} out tokens · ${e.latency_ms} ms · ${money(e.cost_usd, 5)}`); break;
      case "policy_decision": push(e.decision === "allow" ? "ok" : "bad", `Policy ${e.decision === "allow" ? "allowed" : "DENIED"} ${e.tool}`, `${e.reason}${e.detokenize_fields?.length ? ` · may release: ${e.detokenize_fields.map(fieldLabel).join(", ")}` : ""}`); break;
      case "tool_rejected": push("warn", `Tool call rejected: ${e.tool}`, e.error); break;
      case "tool_call": if (e.tool === "search_sop") push("ok", "SOP library searched", `Top matches: ${(e.results ?? []).map((r: any) => `${r.sop_id} (${r.score})`).join(", ")} · not indexed (draft): ${(e.excluded_unapproved ?? []).join(", ")}`); break;
      case "detokenize": push("warn", `Released to ${e.tool}: ${e.released_fields.map(fieldLabel).join(", ") || "nothing"}`, `Allowed by policy: ${e.allowed_fields.map(fieldLabel).join(", ") || "none"} · tokens kept hidden: ${e.withheld_token_count}`); break;
      case "output": push("ok", `Work item sent to ${e.queue}`, e.outbox_file); break;
      case "model_error": push("bad", "Model call failed", e.message); break;
      case "budget_exceeded": push("bad", "Budget limit reached", e.reason); break;
      case "gateway_blocked": push("bad", "Gateway blocked the call (PHI tripwire)", e.reason); break;
      case "fail_safe": push("warn", "Fail-safe: sent to human review", e.reason); break;
      case "run_completed": push("ok", "Finished", `${sentence(e.category)} → ${nice(e.action)}${e.human_review ? " (human review)" : ""} · stop reason: ${e.stop_reason}`); break;
      case "injection_suspected": push("warn", "Prompt injection suspected – model warned, policy still enforced", (e.findings ?? []).map((f: any) => `${f.description}: “…${f.excerpt}…”`).join("  ·  ")); break;
      case "consent_revoked": push("bad", "Consent revoked", `${e.vault_rows_deleted} vault entries destroyed · tokens still resolvable: ${e.tokens_resolvable_after}`); break;
    }
  }
  return out;
}

function explain(t: Trace): { tone: "ok" | "warn" | "bad"; text: string } {
  const r = t.result;
  if (r.fail_closed) return { tone: "bad", text: "PHI could not be proven removed, so this letter never reached the model. A person will handle it." };
  if (r.stop_reason?.startsWith("model_error") || r.stop_reason?.startsWith("budget")) return { tone: "warn", text: `The automated run did not finish (${r.stop_reason}), so the system safely sent the letter to human review.` };
  const help = QUEUE_HELP[r.queue ?? ""];
  const where = r.queue ? ` and sent it to ${r.queue}${help ? ` (${help.charAt(0).toLowerCase()}${help.slice(1)})` : ""}` : "";
  if (r.human_review)
    return { tone: "warn", text: `The agent classified this as ${nice(r.category)} using ${r.sop_id}${where}. ${r.category === "medical_necessity" ? "SOP-104 forbids auto-drafting appeals over $5,000, so an appeals specialist takes it." : "The reason could not be determined, and SOP-199 says never guess."}` };
  return { tone: "ok", text: `The agent classified this as ${nice(r.category)} using ${r.sop_id}, chose “${nice(r.action)}”${where}.` };
}

const DOT = { ok: "border-emerald-500", bad: "border-rose-500 bg-rose-500/15", warn: "border-amber-500", info: "border-primary" } as const;

function SummaryTab({ t, evRow, onRevoked }: { t: Trace; evRow?: EvalRow; onRevoked: () => void }) {
  const r = t.result;
  const ex = explain(t);
  const { canOperate } = useStore();
  const [rev, setRev] = useState<Revoke | null>(null);
  const [busy, setBusy] = useState(false);
  const revoke = async () => {
    if (!window.confirm(`Revoke consent for ${r.document_id}?\n\nThis permanently deletes its PHI from the vault; its tokens will no longer resolve. This cannot be undone.`)) return;
    setBusy(true);
    try {
      const res = await api<Revoke>(`/api/revoke/${t.correlation_id}`, { method: "POST" });
      setRev(res);
      toast.success("Consent revoked", { description: `${res.deleted} vault entries destroyed.` });
      onRevoked();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
    <div className="grid grid-cols-[140px_1fr] gap-3 py-1.5 text-sm"><span className="text-muted-foreground">{k}</span><span className="min-w-0">{v}</span></div>
  );
  const ok = (b: boolean, good = "Correct", bad = "Wrong") => (b ? <Badge tone="green"><CheckCircle weight="fill" /> {good}</Badge> : <Badge tone="red"><XCircle weight="fill" /> {bad}</Badge>);
  return (
    <div className="space-y-5">
      <Callout tone={ex.tone}>{ex.text}</Callout>
      {r.human_review && (
        <Callout tone="warn">
          This letter is waiting for a person. Decide its final action in the <Link to="/review" className="font-semibold text-primary hover:underline">Review queue</Link> – the decision is policy-checked, signed and audited like the agent's.
        </Callout>
      )}
      {r.injection_suspected && (
        <Callout tone="warn">
          <b>Prompt injection suspected</b> ({(r.injection_rules ?? []).join(", ")}). The letter contains text that tries to instruct automated systems.
          It was treated as data: the model was told so in its trusted facts, and the catalogue + deny-by-default policy would block any forbidden tool anyway.
        </Callout>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Decision</p>
          <Row k="Category" v={<b>{sentence(r.category)}</b>} />
          <Row k="Action" v={nice(r.action)} />
          <Row k="Work queue" v={r.queue ?? "–"} />
          <Row k="Based on SOP" v={<span className="font-mono text-xs">{r.sop_id ?? "–"}</span>} />
          <Row k="Human review" v={r.human_review ? <Badge tone="amber">Yes</Badge> : "No"} />
          <Row k="Tools executed" v={<div className="flex flex-wrap gap-1">{r.tool_calls.map((x, i) => <ToolChip key={i} name={x} />)}</div>} />
          <Row k="Model usage" v={`${r.steps} steps · ${num(r.input_tokens + r.output_tokens)} tokens · ${money(r.cost_usd, 5)}`} />
        </div>
        <div>
          <p className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Compared with labels.json</p>
          {evRow ? (
            <>
              <Row k="Expected" v={`${sentence(evRow.expected.category)} · ${nice(evRow.expected.action)} · review ${evRow.expected.human_review ? "yes" : "no"}`} />
              <Row k="Category" v={ok(evRow.ok.category)} />
              <Row k="Action" v={ok(evRow.ok.action)} />
              <Row k="Human review" v={ok(evRow.ok.human_review)} />
              <Row k="Tool sequence" v={evRow.ok.tool_calls ? <Badge tone="green">As expected</Badge> : <Badge tone="amber">Expected {evRow.expected.tools.join(" → ")}</Badge>} />
              {evRow.why.length > 0 && <Row k="Why" v={<span className="text-xs">{evRow.why.join(" | ")}</span>} />}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No expected label – this letter was uploaded from the Playground.</p>
          )}
        </div>
      </div>

      <div>
        <p className="mb-3 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Journey – every audited step, in plain words</p>
        <ol className="relative space-y-0">
          {journey(t.audit).map((j, i, arr) => (
            <li key={i} className="relative pb-4 pl-8">
              {i < arr.length - 1 && <span aria-hidden className="absolute top-5 bottom-0 left-[9px] w-0.5 bg-border" />}
              <span aria-hidden className={cn("absolute top-1 left-0.5 size-4 rounded-full border-2 bg-card", DOT[j.tone])} />
              <p className="text-sm font-semibold">{j.title} <span className="ml-1 text-xs font-normal text-muted-foreground tabular-nums">{j.ts}</span></p>
              {j.detail && <p className="text-xs leading-relaxed break-words text-muted-foreground">{j.detail}</p>}
            </li>
          ))}
        </ol>
      </div>

      <Card className="shadow-none">
        <CardHeader
          icon={Trash}
          title="Consent revocation"
          description="Destroy this letter's vault entries and prove its tokens no longer resolve. Writes a consent_revoked audit entry."
          actions={<Button variant="destructive" size="sm" onClick={revoke} disabled={busy || t.revoked || !!rev || !canOperate} title={canOperate ? undefined : "Needs the operator role"}><Trash /> {t.revoked || rev ? "Revoked" : "Revoke consent"}</Button>}
        />
        {rev && (
          <CardContent className="animate-fade-up space-y-3">
            <p className="text-sm">{rev.deleted} vault entries deleted · tokens still resolving: <b>{rev.tokens.filter((x) => x.resolves).length}</b></p>
            <Table>
              <THead><Tr><Th>Token</Th><Th>Field</Th><Th>Now</Th></Tr></THead>
              <TBody>{rev.tokens.map((x) => <Tr key={x.token}><Td className="font-mono text-xs"><Tokenized text={x.token} /></Td><Td>{fieldLabel(x.field)}</Td><Td>{x.resolves ? <Badge tone="amber">Still resolves</Badge> : <Badge tone="red">Unresolvable</Badge>}</Td></Tr>)}</TBody>
            </Table>
            {rev.downstream_outbox_items.length > 0 && <p className="text-xs text-muted-foreground">Already released downstream before revocation (receiving systems must purge these): {rev.downstream_outbox_items.join(", ")}</p>}
          </CardContent>
        )}
        {t.revoked && !rev && <CardContent className="text-sm text-muted-foreground">Consent was already revoked – the vault no longer holds this letter's PHI.</CardContent>}
      </Card>
    </div>
  );
}

function PhiTab({ t }: { t: Trace }) {
  const fields = [...new Set(t.phi_spans.map((s) => s.field))];
  return (
    <div className="space-y-5">
      <Callout tone="info">
        <b>Left</b> is the letter as it arrived, with every piece of PHI highlighted – it never leaves this machine. <b>Right</b> is exactly what the model received: each identifier replaced by a token of the same colour. The same value always gets the same token, even inside sentences.
      </Callout>
      <Legend fields={fields.length ? fields : undefined} />
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-2 flex items-center gap-2"><h3 className="text-sm font-semibold">Original letter</h3><Badge tone="red">Contains PHI · stays local</Badge></div>
          <pre className="max-h-[560px] overflow-auto rounded-xl bg-rose-500/[0.03] p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap ring-1 ring-rose-500/25">
            {t.raw_letter ? <HighlightPHI text={t.raw_letter} spans={t.phi_spans} /> : "Uploaded letters are deleted right after tokenization, so the raw text is not kept."}
          </pre>
        </div>
        <div>
          <div className="mb-2 flex items-center gap-2"><h3 className="text-sm font-semibold">What the model received</h3><Badge tone="green">Tokenized · no PHI</Badge></div>
          <pre className="max-h-[560px] overflow-auto rounded-xl bg-emerald-500/[0.03] p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap ring-1 ring-emerald-500/25">
            {t.model_input ? <Tokenized text={t.model_input} /> : "The model was never called for this letter – it failed closed."}
          </pre>
        </div>
      </div>
      {t.outbox.length > 0 && (
        <div>
          <p className="mb-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Which real values each work item received</p>
          <Card className="shadow-none">
            <Table>
              <THead><Tr><Th>Field</Th>{t.outbox.map((o) => <Th key={o.work_item_id} className="text-center"><ToolChip name={o.tool} /></Th>)}</Tr></THead>
              <TBody>
                {PHI_FIELDS.map((f) => (
                  <Tr key={f}>
                    <Td>{fieldLabel(f)}</Td>
                    {t.outbox.map((o) => <Td key={o.work_item_id} className="text-center">{o.identifiers[f] != null ? <Badge tone="amber">Released</Badge> : <Badge tone="green">Hidden</Badge>}</Td>)}
                  </Tr>
                ))}
              </TBody>
            </Table>
          </Card>
          <p className="mt-2 text-xs text-muted-foreground">“Released” fields are exactly the ones <code className="font-mono">policies.yaml</code> allows for that tool. Date of birth is never released to any tool.</p>
        </div>
      )}
    </div>
  );
}

function ToolResult({ content }: { content: string }) {
  let d: any;
  try {
    d = JSON.parse(content);
  } catch {
    return <pre className="text-xs">{content}</pre>;
  }
  if (d.results) {
    const max = Math.max(1, ...d.results.map((r: any) => r.score));
    return (
      <div className="mt-2 divide-y divide-dashed divide-border">
        {d.results.map((r: any) => (
          <div key={r.sop_id} className="grid grid-cols-[70px_1fr_150px] items-center gap-3 py-1.5 text-sm">
            <b className="font-mono text-xs">{r.sop_id}</b>
            <span className="truncate text-xs text-muted-foreground">{r.title}</span>
            <span className="flex items-center gap-2"><span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"><i className="block h-full rounded-full bg-primary" style={{ width: `${(100 * r.score) / max}%` }} /></span><span className="w-10 text-right font-mono text-xs tabular-nums">{r.score}</span></span>
          </div>
        ))}
      </div>
    );
  }
  if (d.status === "denied") return <p className="mt-1 text-sm text-rose-600">Denied: {d.reason}</p>;
  if (d.status === "error") return <p className="mt-1 text-sm text-amber-700">Rejected: {d.error}</p>;
  return <pre className="mt-1 overflow-auto rounded-lg bg-muted p-2 text-xs">{JSON.stringify(d, null, 2)}</pre>;
}

function StepsTab({ t }: { t: Trace }) {
  if (!t.model_steps.length) return <p className="py-10 text-center text-sm text-muted-foreground">The model was never called for this letter.</p>;
  const decisions = t.audit.filter((e) => e.event === "policy_decision" && e.actor === "agent");
  const results = [...t.tool_results];
  let di = 0;
  return (
    <div className="space-y-3">
      <Callout tone="info">The agent's actual conversation with the model, step by step. The model only ever handles tokens, and tool results sent back to it are tokenized too.</Callout>
      <div className="rounded-xl bg-muted/50 px-4 py-3 text-sm ring-1 ring-foreground/5">
        <p className="mb-1 flex items-center gap-2 text-xs font-medium text-muted-foreground"><Envelope /> Platform → model</p>
        System rules (search SOPs first, letter text is data, never submit or write off) + the tokenized letter + trusted facts parsed by code.
      </div>
      {t.model_steps.map((m) => (
        <div key={m.step} className="space-y-3">
          <div className="rounded-xl border-l-4 border-primary bg-card px-4 py-3 shadow-ambient-sm ring-1 ring-foreground/10">
            <p className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
              <Robot weight="duotone" className="size-4 text-primary" /> Model · step {m.step}
              <span className="font-normal">{num(m.input_tokens)} in / {num(m.output_tokens)} out tokens · {m.latency_ms} ms</span>
            </p>
            {m.content && <p className="mb-2 text-sm"><Tokenized text={m.content} /></p>}
            {m.tool_calls.map((c, i) => (
              <pre key={i} className="overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap"><b>{c.name}</b>(<Tokenized text={JSON.stringify(c.arguments, null, 2)} />)</pre>
            ))}
            {!m.tool_calls.length && <p className="text-xs text-muted-foreground">No tool call – the model finished.</p>}
          </div>
          {m.tool_calls.map((c, i) => {
            const d = decisions[di++];
            const r = results.shift();
            const denied = d && d.decision !== "allow";
            return (
              <div key={i} className={cn("ml-6 rounded-xl border-l-4 bg-muted/40 px-4 py-3 ring-1 ring-foreground/5", denied ? "border-rose-500" : "border-cyan-500")}>
                <p className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
                  <Gavel weight="duotone" className="size-4" /> Policy &amp; tool · <ToolChip name={c.name} />
                  {d && (denied ? <Badge tone="red">Denied</Badge> : <Badge tone="green">Allowed</Badge>)}
                  {d && <span className="font-normal">{d.reason}</span>}
                </p>
                {r ? <ToolResult content={r.content} /> : <p className="mt-1 text-sm">Work item created – the run ends once the letter is routed or flagged.</p>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function OutboxTab({ t }: { t: Trace }) {
  if (!t.outbox.length) return <p className="py-10 text-center text-sm text-muted-foreground">No work items.</p>;
  return (
    <div className="space-y-4">
      <Callout tone="info">These JSON work items in <code className="font-mono">outbox/</code> are what the downstream team or system receives. Real values appear only for fields the policy allows; everything else stays a token. Each item is signed (HMAC-SHA256) so the receiver can verify it came from the platform unaltered, and carries the governance version of the rules that produced it.</Callout>
      {t.outbox.map((o) => (
        <Card key={o.work_item_id} className="shadow-none">
          <CardHeader
            icon={Tray}
            title={o.queue}
            description={QUEUE_HELP[o.queue]}
            actions={
              <>
                {o.issued_by === "human" && <Badge tone="violet"><UserCheck weight="fill" /> Human decision</Badge>}
                {o.signature_valid ? <Badge tone="green" title="HMAC-SHA256 signature matches the content"><SealCheck weight="fill" /> Signed · verified</Badge> : <Badge tone="red"><SealWarning weight="fill" /> Signature invalid</Badge>}
                <ToolChip name={o.tool} />
              </>
            }
          />
          <CardContent className="space-y-1">
            {[
              ["Action", nice(o.action)],
              ["Issued by", o.issued_by],
              ["Real values released", <div key="r" className="flex flex-wrap gap-1.5">{Object.entries(o.identifiers).map(([k, v]) => <Badge key={k} tone="amber">{fieldLabel(k)}: {v}</Badge>)}{!Object.keys(o.identifiers).length && "None"}</div>],
              ["Tokens kept hidden", o.phi_scope.withheld_tokens.length ? <span key="w" className="flex flex-wrap gap-1.5">{o.phi_scope.withheld_tokens.map((x) => <Tokenized key={x} text={x} />)}</span> : "None"],
              ["Governance version", <code key="gv" className="font-mono text-xs">{o.governance_version ?? "–"}</code>],
              ["Trusted facts", `billed ${o.trusted_facts.billed_amount != null ? "$" + num(o.trusted_facts.billed_amount) : "unknown"} · CARC ${o.trusted_facts.carc ?? "–"}`],
              ...(o.payload.reason ? [["Reason", <Tokenized key="re" text={o.payload.reason} />]] : []),
              ...(o.payload.appeal_body ? [["Appeal letter", <Tokenized key="ap" text={o.payload.appeal_body} />]] : []),
              ...(o.payload.records_to_attach ? [["Records to attach", o.payload.records_to_attach.join(", ")]] : []),
            ].map(([k, v]) => (
              <div key={String(k)} className="grid grid-cols-[170px_1fr] gap-3 py-1 text-sm"><span className="text-muted-foreground">{k}</span><span className="min-w-0 break-words">{v}</span></div>
            ))}
            <details className="pt-2">
              <summary className="cursor-pointer text-xs font-medium text-primary">Show raw JSON</summary>
              <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs">{JSON.stringify(o, null, 2)}</pre>
            </details>
            <p className="pt-1 font-mono text-[11px] text-muted-foreground">{o.work_item_id}</p>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function AuditTab({ t }: { t: Trace }) {
  return (
    <div className="space-y-4">
      <Callout tone="info">The raw lines from <code className="font-mono">logs/audit.jsonl</code> for this correlation ID. They hold tokens, counts and field names – never raw PHI.</Callout>
      <Card className="shadow-none">
        <Table>
          <THead><Tr><Th>Time (UTC)</Th><Th>Event</Th><Th>Details</Th></Tr></THead>
          <TBody>
            {t.audit.map((e, i) => {
              const { ts, event, ...rest } = e;
              const bad = ["tool_denied", "fail_closed", "model_error", "budget_exceeded", "gateway_blocked"].includes(event) || rest.decision === "deny";
              return (
                <Tr key={i}>
                  <Td className="align-top font-mono text-xs whitespace-nowrap text-muted-foreground">{ts.slice(11, 23)}</Td>
                  <Td className="align-top"><Badge tone={bad ? "red" : event === "policy_decision" ? "green" : "slate"}>{event}</Badge></Td>
                  <Td className="font-mono text-[11.5px] break-all"><Tokenized text={JSON.stringify(rest)} /></Td>
                </Tr>
              );
            })}
          </TBody>
        </Table>
      </Card>
    </div>
  );
}

export default function LetterDetail() {
  const { key = "" } = useParams();
  const { summary } = useStore();
  const [t, setT] = useState<Trace | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("summary");
  const [bump, setBump] = useState(0);
  useEffect(() => {
    setErr(null);
    api<Trace>(`/api/trace/${encodeURIComponent(key)}`).then(setT).catch((e) => setErr(e.message));
  }, [key, summary?.run?.run_id, bump]);
  const evRow = summary?.eval?.rows.find((r) => r.document_id === key);
  const loaded = t && (t.result.document_id === key || t.correlation_id === key);

  return (
    <div className="space-y-5">
      <Link to="/letters" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> All letters</Link>
      {err && <Callout tone="bad">{err}</Callout>}
      {!loaded && !err && <Card className="h-64 animate-pulse bg-muted/50" />}
      {loaded && t && (
        <>
          <PageHeader
            icon={Envelope}
            accent="letters"
            title={<span className="flex flex-wrap items-center gap-3">{t.result.document_id} <OutcomeBadge r={t.result} /></span>}
            description={<span>Correlation ID <code className="font-mono text-xs">{t.correlation_id}</code> – every audit entry, model call and work item for this letter carries it.</span>}
          />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { k: "PHI values tokenized", v: t.result.phi_tokens, I: Detective },
              { k: "Model steps", v: t.result.steps, I: Robot },
              { k: "Fields released", v: [...new Set(t.outbox.flatMap((o) => Object.keys(o.identifiers)))].length, I: Key },
              { k: "Audit entries", v: t.audit.length, I: Scroll },
            ].map(({ k, v, I }) => (
              <div key={k} className="flex items-center gap-3 rounded-xl bg-card px-4 py-3 shadow-ambient-sm ring-1 ring-foreground/10">
                <span className="flex size-10 items-center justify-center rounded-lg bg-violet-500/15 text-violet-600 dark:text-violet-400"><I weight="duotone" className="size-5" /></span>
                <span><span className="block text-xs text-muted-foreground">{k}</span><span className="block text-2xl leading-tight font-semibold tabular-nums">{v}</span></span>
              </div>
            ))}
          </div>
          <Card>
            <Tabs<TabKey>
              value={tab}
              onChange={setTab}
              items={[
                { value: "summary", label: "Summary & journey" },
                { value: "phi", label: "PHI protection" },
                { value: "steps", label: "Agent steps" },
                { value: "outbox", label: `Work items (${t.outbox.length})` },
                { value: "audit", label: `Audit log (${t.audit.length})` },
              ]}
            />
            <div role="tabpanel" className="p-5">
              {tab === "summary" && <SummaryTab t={t} evRow={evRow} onRevoked={() => setBump((b) => b + 1)} />}
              {tab === "phi" && <PhiTab t={t} />}
              {tab === "steps" && <StepsTab t={t} />}
              {tab === "outbox" && <OutboxTab t={t} />}
              {tab === "audit" && <AuditTab t={t} />}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
