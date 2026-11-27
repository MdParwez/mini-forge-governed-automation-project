import { useEffect, useState } from "react";
import { BookOpenText, CheckCircle, CircleNotch, Cpu, Fingerprint, Flask, Gavel, Robot, SealCheck, Tray, Warning, XCircle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge, ToolChip } from "@/components/ui/badge";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { api, type Config, type Governance, type SimVerdict } from "@/lib/api";
import { PHI_FIELDS, fieldLabel } from "@/lib/phi";
import { QUEUE_HELP } from "@/lib/copy";
import { nice } from "@/lib/utils";

const cond = (when?: Record<string, any>) =>
  !when
    ? "Always"
    : Object.entries(when)
        .map(([k, v]) => (k.endsWith("_max") ? `${nice(k.slice(0, -4))} ≤ ${typeof v === "number" ? "$" + v.toLocaleString() : v}` : `${nice(k)} = ${nice(String(v))}`))
        .join(" and ");

/** Which rules are in force, as one fingerprint – and whether they changed since the latest run. */
function GovernanceCard() {
  const [g, setG] = useState<Governance | null>(null);
  useEffect(() => {
    api<Governance>("/api/governance").then(setG).catch(() => setG(null));
  }, []);
  return (
    <Card>
      <CardHeader icon={Fingerprint} title="Governance version" description="A SHA-256 fingerprint of every rule that governs a decision. It is stamped on each run, audit entry and work item." />
      <CardContent className="space-y-3">
        {!g ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <code className="rounded-lg bg-muted px-3 py-1.5 font-mono text-lg font-semibold tracking-wider">{g.current.version}</code>
              {g.latest_run && (g.drift.length ? (
                <Badge tone="amber"><Warning weight="fill" /> Changed since the latest run ({g.latest_run.version})</Badge>
              ) : (
                <Badge tone="green"><SealCheck weight="fill" /> Same rules as the latest run</Badge>
              ))}
            </div>
            {g.drift.length > 0 && <p className="text-sm text-amber-700 dark:text-amber-300">Changed: {g.drift.join(", ")}. Decisions in the latest run were made under the previous version – re-run to apply the new rules.</p>}
            <div className="max-h-56 overflow-auto rounded-lg ring-1 ring-foreground/10">
              <Table>
                <THead><Tr><Th>Governed component</Th><Th>SHA-256 (first 16)</Th></Tr></THead>
                <TBody>
                  {Object.entries(g.current.components).map(([k, v]) => (
                    <Tr key={k} className={g.drift.includes(k) ? "bg-amber-500/10" : undefined}><Td className="font-mono text-xs">{k}</Td><Td className="font-mono text-xs text-muted-foreground">{v}</Td></Tr>
                  ))}
                </TBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Ask the policy a question without running anything: both engines answer side by side. */
function Simulator({ tools }: { tools: string[] }) {
  const [tool, setTool] = useState("draft_appeal");
  const [category, setCategory] = useState("medical_necessity");
  const [amount, setAmount] = useState("2300");
  const [carc, setCarc] = useState("50");
  const [res, setRes] = useState<Record<string, SimVerdict> | null>(null);
  const [busy, setBusy] = useState(false);
  const ask = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    try {
      setRes(await api<Record<string, SimVerdict>>("/api/policy/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool, category: category || null, billed_amount: amount === "" ? null : Number(amount), carc: carc || null }),
      }));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    ask();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const field = "h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const cats = ["medical_necessity", "timely_filing", "authorization_missing", "missing_or_invalid_info", "duplicate_claim", "coverage_terminated", "unknown"];
  return (
    <Card>
      <CardHeader icon={Flask} title="Policy simulator" description="What would the policy decide? Uses the real YAML and Cedar engines and the trusted-facts guard – nothing is executed." />
      <CardContent className="space-y-4">
        <form onSubmit={ask} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className="col-span-2 space-y-1 text-xs font-medium sm:col-span-1">Tool<select className={field} value={tool} onChange={(e) => setTool(e.target.value)}>{tools.map((t) => <option key={t}>{t}</option>)}</select></label>
          <label className="col-span-2 space-y-1 text-xs font-medium sm:col-span-1">Claimed category<select className={field} value={category} onChange={(e) => setCategory(e.target.value)}>{cats.map((x) => <option key={x} value={x}>{nice(x)}</option>)}</select></label>
          <label className="space-y-1 text-xs font-medium">Billed amount ($)<input className={field} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} placeholder="unknown" /></label>
          <label className="space-y-1 text-xs font-medium">Reason code (CARC)<input className={field} value={carc} onChange={(e) => setCarc(e.target.value.replace(/\D/g, "").slice(0, 3))} placeholder="none" /></label>
          <Button type="submit" size="sm" disabled={busy} className="col-span-2 sm:col-span-4 sm:justify-self-start">{busy ? <CircleNotch className="animate-spin" /> : <Gavel />} Ask the policy</Button>
        </form>
        {res && (
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(res).map(([engine, v]) => (
              <div key={engine} className={v.allowed ? "rounded-xl bg-emerald-500/8 p-3 ring-1 ring-emerald-600/20" : "rounded-xl bg-rose-500/8 p-3 ring-1 ring-rose-600/20"}>
                <p className="flex items-center gap-2 text-sm font-semibold">{v.allowed ? <CheckCircle weight="fill" className="size-4 text-emerald-600" /> : <XCircle weight="fill" className="size-4 text-rose-600" />}{engine.toUpperCase()} · {v.allowed ? "Allow" : "Deny"}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{v.reason}</p>
                {v.allowed && <p className="mt-1 text-xs">Releases: {v.release.length ? v.release.map(fieldLabel).join(", ") : "nothing"}</p>}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function Policy() {
  const [c, setC] = useState<Config | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<Config>("/api/config").then(setC).catch((e) => setErr(e.message));
  }, []);
  return (
    <div className="space-y-5">
      <PageHeader
        icon={Gavel}
        accent="policy"
        title="Policy & catalogue"
        description={<>Everything the platform enforces, read live from <code className="font-mono text-xs">config/agents.yaml</code>, <code className="font-mono text-xs">config/policies.yaml</code> and the SOP library. Deny by default: anything not listed here is refused.</>}
      />
      {err && <Card className="p-6 text-sm text-rose-600">{err}</Card>}
      {!c && !err && <Card className="h-64 animate-pulse bg-muted/50" />}
      {c && (
        <>
          <div className="grid gap-4 xl:grid-cols-2">
            <GovernanceCard />
            <Simulator tools={[...c.agents.denial_triage.allowed_tools, "submit_to_payer", "write_off"]} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader icon={Robot} title="Agent catalogue" description="Only agents listed here can run" />
              <CardContent className="space-y-3">
                {Object.entries(c.agents).map(([name, a]) => (
                  <div key={name} className="space-y-2 text-sm">
                    <div className="flex items-center gap-2"><b className="font-mono">{name}</b><Badge tone="green">Approved</Badge></div>
                    <p className="text-muted-foreground">{a.description}</p>
                    <div className="flex flex-wrap gap-1.5">{a.allowed_tools.map((t) => <ToolChip key={t} name={t} />)}</div>
                    <div className="grid grid-cols-3 gap-2 pt-1">
                      {[["Model steps", a.max_steps], ["Tokens", a.max_tokens_per_run.toLocaleString()], ["Cost", `$${a.max_cost_usd_per_run}`]].map(([k, v]) => (
                        <div key={k} className="rounded-lg bg-muted/50 px-3 py-2"><p className="text-xs text-muted-foreground">Max {k} / letter</p><p className="font-semibold tabular-nums">{v}</p></div>
                      ))}
                    </div>
                  </div>
                ))}
                <p className="rounded-lg bg-sky-500/8 px-3 py-2 text-xs leading-relaxed text-muted-foreground ring-1 ring-sky-600/15">Any other agent (e.g. <code className="font-mono">python run.py --agent rogue_agent</code>) is refused before a single letter is read, and the refusal is audited.</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader icon={Cpu} title="Model & gateway" description="The only path to the model" />
              <CardContent className="space-y-2 text-sm">
                {[
                  ["Provider", c.settings.provider],
                  ["Model", <b key="m">{c.settings.model}</b>],
                  ["Policy engine", `${c.settings.policy_engine} (switch with --engine cedar)`],
                  ["Gateway", "Checks the limits before and after each call, blocks any payload containing raw PHI, logs model, tokens, cost and correlation ID"],
                  ["Reference price", `${c.reference_model}: $${c.reference_price.input} / $${c.reference_price.output} per 1M input / output tokens – shows what a free run would cost on a paid model`],
                ].map(([k, v]) => (
                  <div key={String(k)} className="grid grid-cols-[130px_1fr] gap-3 py-1"><span className="text-muted-foreground">{k}</span><span>{v}</span></div>
                ))}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader icon={Gavel} title="Action policy" description="A tool runs only if a rule allows it; explicit denies always win. “Released” = the real value goes into that tool's work item; “Hidden” = it stays a token." />
            <Table>
              <THead>
                <Tr><Th>Tool</Th><Th>Effect</Th><Th>Condition</Th>{PHI_FIELDS.map((f) => <Th key={f} className="text-center">{fieldLabel(f)}</Th>)}</Tr>
              </THead>
              <TBody>
                {c.policies.rules.map((r) => (
                  <Tr key={r.tool}>
                    <Td><ToolChip name={r.tool} /></Td>
                    <Td>{r.effect === "allow" ? <Badge tone="green">Allow</Badge> : <Badge tone="red">Deny</Badge>}</Td>
                    <Td className="text-muted-foreground">{r.effect === "allow" ? cond(r.when) : "Never, for any agent"}</Td>
                    {PHI_FIELDS.map((f) => (
                      <Td key={f} className="text-center">{r.effect !== "allow" ? <span className="text-muted-foreground">–</span> : (r.detokenize ?? []).includes(f) ? <Badge tone="amber">Released</Badge> : <Badge tone="green">Hidden</Badge>}</Td>
                    ))}
                  </Tr>
                ))}
                <Tr>
                  <Td><ToolChip name="anything else" /></Td><Td><Badge tone="red">Deny</Badge></Td><Td className="text-muted-foreground">Default</Td>
                  {PHI_FIELDS.map((f) => <Td key={f} className="text-center text-muted-foreground">–</Td>)}
                </Tr>
              </TBody>
            </Table>
            <CardContent className="border-t border-border text-xs leading-relaxed text-muted-foreground">
              Conditions use facts parsed by code (the billed amount), and a claimed category must match the letter's stated reason code – so the model cannot unlock an action by mislabelling a letter.
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader icon={Tray} title="Work queues" description="Where each action is routed" />
              <Table>
                <THead><Tr><Th>Action</Th><Th>Queue</Th><Th>What the team does</Th></Tr></THead>
                <TBody>
                  {Object.entries(c.policies.work_queues).map(([a, q]) => (
                    <Tr key={a}><Td className="font-mono text-xs">{a}</Td><Td className="font-medium whitespace-nowrap">{q}</Td><Td className="text-xs text-muted-foreground">{QUEUE_HELP[q]}</Td></Tr>
                  ))}
                </TBody>
              </Table>
            </Card>
            <Card>
              <CardHeader icon={BookOpenText} title="SOP library" description="Only approved SOPs are indexed and searchable" />
              <Table>
                <THead><Tr><Th>SOP</Th><Th>Title</Th><Th>Status</Th></Tr></THead>
                <TBody>
                  {c.sops.map((s) => (
                    <Tr key={s.sop_id}>
                      <Td className="font-mono text-xs font-semibold">{s.sop_id}</Td>
                      <Td className="text-sm">{s.title.replace(/^SOP-\d+\s*(\(.*?\))?:?\s*/, "")}</Td>
                      <Td>{s.indexed ? <Badge tone="green">Approved</Badge> : <Badge tone="red">{nice(s.status)} – excluded</Badge>}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
