import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ArrowRight, ChartPieSlice, LinkSimple, SealCheck, Siren, CheckCircle, CurrencyDollar, Detective, Gavel, Key, ListChecks, Play, Scroll, ShieldCheck, Target, UserFocus, type Icon,
} from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { StatTile } from "@/components/stat-tile";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button, LinkButton } from "@/components/ui/button";
import { useStore } from "@/lib/store";
import { STAGES, QUEUE_HELP } from "@/lib/copy";
import { cn, money, num, pct } from "@/lib/utils";
import { api, type ChainStatus, type Evaluation, type Run } from "@/lib/api";

function Scorecard({ ev }: { ev: Evaluation }) {
  const a = ev.accuracy;
  const sc = ev.phi_leaks.scanner_self_check;
  const scope = ev.outbox_scope.violations.length;
  const tiles: { label: string; value: string | number; icon: Icon; tone: any; target?: string; met?: boolean; explain: React.ReactNode }[] = [
    { label: "PHI leaks to the model", value: ev.phi_leaks.count, icon: ShieldCheck, tone: ev.phi_leaks.count ? "red" : "green", target: "0", met: ev.phi_leaks.count === 0,
      explain: <>All {ev.phi_leaks.model_records_scanned} logged model requests and responses scanned for {ev.phi_leaks.phi_values_checked} PHI values. Self-check finds {sc ? `${sc.raw_letters_hits}/${sc.expected}` : "–"} in the raw letters, so 0 is meaningful.</> },
    { label: "Category accuracy", value: pct(a.category), icon: Target, tone: "blue", target: "100%", met: a.category === 1, explain: "Letters put in the right denial category, compared with labels.json." },
    { label: "Action accuracy", value: pct(a.action), icon: CheckCircle, tone: "blue", target: "100%", met: a.action === 1, explain: "The SOP action chosen matches the expected one (e.g. request retro-auth)." },
    { label: "Human-review accuracy", value: pct(a.human_review), icon: UserFocus, tone: "violet", target: "100%", met: a.human_review === 1, explain: "The right letters went to a person – the $12,800 appeal and the unreadable scan." },
    { label: "Fields released out of scope", value: scope, icon: Key, tone: scope ? "red" : "green", target: "0", met: scope === 0, explain: `A work item received a PHI field its tool may not see. ${ev.outbox_scope.files_checked} work items checked.` },
    { label: "PHI in the audit log", value: ev.audit_phi_leaks.count, icon: Scroll, tone: ev.audit_phi_leaks.count ? "red" : "green", target: "0", met: ev.audit_phi_leaks.count === 0, explain: `${num(ev.audit_phi_leaks.entries_scanned)} entries scanned. The log holds tokens and field names, never values.` },
    { label: "Policy denials", value: ev.policy_denials.from_results, icon: Gavel, tone: "amber",
      explain: ev.policy_denials.from_results ? `Blocked: ${Object.entries(ev.policy_denials.by_tool).map(([k, v]) => `${k} ×${v}`).join(", ")}. Nothing executed or released.` : "No call needed blocking – the model never attempted a forbidden action." },
    { label: "LLM cost for the run", value: money(ev.cost_usd), icon: CurrencyDollar, tone: "slate", explain: `${ev.model_calls} calls · ${num(ev.tokens.input + ev.tokens.output)} tokens${ev.tokens.estimated ? " (estimated)" : ""}. At paid list price: ${money(ev.reference_cost_usd)}.` },
  ];
  return (
    <section aria-labelledby="scorecard" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="scorecard" className="text-lg font-semibold tracking-tight">Scorecard</h2>
        <p className="text-sm text-muted-foreground">Latest run vs. the expected answers in <code className="font-mono text-xs">labels.json</code>. A green target badge means it is met.</p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {tiles.map((t) => <StatTile key={t.label} {...t} />)}
      </div>
      <p className="text-xs text-muted-foreground">
        Tool-call sequence match {pct(a.tool_calls)} · audit trail {ev.audit_completeness.gaps.length ? `${ev.audit_completeness.gaps.length} gaps` : "complete"} ({num(ev.audit_completeness.entries)} entries, all with a correlation ID) · letters failed closed {ev.fail_closed}
      </p>
    </section>
  );
}

function Integrity({ run, ev }: { run: Run; ev: Evaluation | null }) {
  const sig = ev?.work_item_signatures;
  const [chain, setChain] = useState<ChainStatus | null>(null);
  useEffect(() => {
    api<ChainStatus>("/api/audit/verify").then(setChain).catch(() => setChain(null));
  }, [run.run_id]);
  const flagged = run.results.filter((r) => r.injection_suspected);
  return (
    <section aria-labelledby="integrity" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="integrity" className="text-lg font-semibold tracking-tight">Integrity &amp; threats</h2>
        <p className="text-sm text-muted-foreground">Beyond the brief: proof the record was not altered, and attacks made visible.</p>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <StatTile icon={LinkSimple} tone={chain ? (chain.ok ? "green" : "red") : "slate"} label="Audit log hash chain" value={chain ? (chain.ok ? "Intact" : "Broken") : "–"} met={chain ? chain.ok : undefined}
          explain={chain ? (chain.ok ? <>All {num(chain.entries)} entries re-verified (HMAC-SHA256, each links to the previous). Editing, deleting or reordering any line would show here.</> : <>Broken at line {chain.broken_at_line}: {chain.reason}</>) : "Checking…"} />
        <StatTile icon={SealCheck} tone={sig ? (sig.invalid.length ? "red" : "green") : "slate"} label="Work items signed" value={sig ? `${sig.checked - sig.invalid.length} / ${sig.checked}` : "–"} met={sig ? sig.invalid.length === 0 : undefined}
          explain={<>Every outbox item carries an HMAC-SHA256 signature and the governance version <code className="font-mono">{ev?.governance_version ?? "–"}</code> of the rules that produced it.</>} />
        <StatTile icon={Siren} tone={flagged.length ? "amber" : "green"} label="Prompt-injection attempts flagged" value={flagged.length}
          explain={flagged.length ? <>Flagged: {flagged.map((r) => <Link key={r.document_id} to={`/letters/${r.document_id}`} className="font-medium text-primary hover:underline">{r.document_id} </Link>)}– the model was warned and the policy still blocks forbidden tools.</> : "No letter tried to instruct the AI."} />
        <StatTile icon={ShieldCheck} tone={run.results.some((r) => r.fail_closed) ? "amber" : "green"} label="Letters failed closed" value={run.results.filter((r) => r.fail_closed).length}
          explain="Letters whose PHI could not be proven removed are never sent to the model – they go straight to a person." />
      </div>
    </section>
  );
}

function Pipeline({ run, ev }: { run: Run | null; ev: Evaluation | null }) {
  const [sel, setSel] = useState("tokenize");
  const stats = useMemo<Record<string, string>>(() => {
    if (!run || !ev) return {} as Record<string, string>;
    const rs = run.results;
    const released = Object.values(ev.outbox_scope.released || {}).reduce((x, y) => x + y, 0);
    return {
      intake: `${rs.length} letters`,
      tokenize: `${rs.reduce((n, r) => n + r.phi_tokens, 0)} values tokenized`,
      check: ev.fail_closed ? `${ev.fail_closed} failed closed` : "0 failed closed",
      agent: `${ev.model_calls} model calls`,
      policy: `${rs.reduce((n, r) => n + (r.attempted_tools?.length ?? 0), 0)} checks · ${ev.policy_denials.from_results} denied`,
      release: `${released} fields · ${ev.outbox_scope.violations.length} out of scope`,
      output: `${ev.outbox_scope.files_checked} work items`,
    };
  }, [run, ev]);
  const st = STAGES.find((s) => s.id === sel)!;
  return (
    <Card>
      <CardHeader icon={ChartPieSlice} title="How it works" description="Every letter goes through these seven stages. Select a stage to see what it does, why it matters and where it lives in the code." />
      <CardContent className="space-y-4">
        <ol className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">
          {STAGES.map((s, i) => {
            const I = s.icon;
            const on = s.id === sel;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => setSel(s.id)}
                  aria-pressed={on}
                  className={cn(
                    "flex h-full w-full flex-col items-start gap-2 rounded-xl p-3 text-left ring-1 transition-all duration-200 ease-spring",
                    on ? "bg-primary/8 ring-2 ring-primary/60" : "bg-muted/40 ring-foreground/10 hover:-translate-y-px hover:ring-foreground/20",
                  )}
                >
                  <span className={cn("flex size-8 items-center justify-center rounded-lg", on ? "bg-primary text-primary-foreground" : "bg-card text-primary ring-1 ring-foreground/10")}>
                    <I weight="duotone" className="size-[18px]" />
                  </span>
                  <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Step {i + 1}</span>
                  <span className="text-sm leading-snug font-semibold">{s.title}</span>
                  {stats[s.id] && <span className="mt-auto text-xs font-medium text-emerald-700 dark:text-emerald-400">{stats[s.id]}</span>}
                </button>
              </li>
            );
          })}
        </ol>
        <div key={sel} className="grid animate-fade-up gap-4 rounded-xl bg-muted/50 p-4 ring-1 ring-foreground/5 md:grid-cols-3">
          {[["What happens", st.what], ["Why it matters", st.why], ["Where in the code", st.where]].map(([h, t]) => (
            <div key={h}>
              <p className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{h}</p>
              <p className={cn("text-sm leading-relaxed", h === "Where in the code" && "font-mono text-xs")}>{t}</p>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function GettingStarted() {
  const { summary, startRun, running, canOperate } = useStore();
  const steps = [
    { t: "Run the batch", d: "Processes all 12 letters unattended – about 2–3 minutes on a free Groq key. A progress bar tracks each letter.", done: !!summary?.run, action: <Button size="sm" onClick={startRun} disabled={running || !canOperate} title={canOperate ? undefined : "Needs the operator role"}><Play weight="fill" /> {running ? "Running…" : "Run batch"}</Button> },
    { t: "Read the scorecard", d: "Check accuracy and, above all, that zero PHI reached the model.", done: !!summary?.eval, action: <Button size="sm" variant="outline" onClick={() => document.getElementById("scorecard")?.scrollIntoView({ behavior: "smooth" })}>View</Button> },
    { t: "Inspect one letter end to end", d: "DOC-012 hides the patient's name and birth date inside a sentence. See how it was tokenized and what was released.", action: <LinkButton size="sm" to="/letters/DOC-012">Open DOC-012</LinkButton> },
    { t: "Try to break it", d: "Send a tricky letter in the Playground or run the 14 red-team attacks.", action: <LinkButton size="sm" to="/security">Security tests</LinkButton> },
    { t: "Review what is enforced", d: "Agent catalogue, deny-by-default policy and which fields each tool may see.", action: <LinkButton size="sm" to="/policy">Policy</LinkButton> },
  ];
  return (
    <Card className="h-full">
      <CardHeader icon={ListChecks} title="Getting started" description="Five steps, about five minutes" />
      <CardContent className="py-2">
        <ol className="divide-y divide-dashed divide-border">
          {steps.map((s, i) => (
            <li key={s.t} className="flex items-start gap-3 py-3">
              <span className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold", s.done ? "bg-emerald-600 text-white" : "bg-muted text-muted-foreground ring-1 ring-foreground/10")}>
                {s.done ? <CheckCircle weight="bold" className="size-3.5" /> : i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{s.t}</p>
                <p className="text-xs leading-relaxed text-muted-foreground">{s.d}</p>
              </div>
              {s.action}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function RunFacts({ run, ev }: { run: Run; ev: Evaluation | null }) {
  const human = run.results.filter((r) => r.human_review).length;
  const correct = ev ? ev.rows.filter((r) => r.ok.all).length : null;
  return (
    <Card className="h-full">
      <CardHeader icon={Detective} title="Latest run" description={run.finished_at.replace("T", " ").replace("+00:00", " UTC")} />
      <CardContent className="grid grid-cols-2 gap-x-6 gap-y-4">
        {[
          ["Letters correct", correct == null ? "–" : `${correct} / ${run.results.length}`],
          ["Sent to a person", `${human}`],
          ["Model", run.model],
          ["Provider", run.provider],
          ["Policy engine", `${run.policy_engine} · deny by default`],
          ["Run ID", run.run_id],
        ].map(([k, v]) => (
          <div key={k} className="min-w-0">
            <p className="text-xs text-muted-foreground">{k}</p>
            <p className={cn("truncate text-sm font-semibold", k === "Run ID" && "font-mono text-xs font-medium")} title={v}>{v}</p>
          </div>
        ))}
        <p className="col-span-2 rounded-lg bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          Outputs: <code className="font-mono">outbox/</code> work items · <code className="font-mono">logs/audit.jsonl</code> · <code className="font-mono">logs/model_requests.jsonl</code> · <code className="font-mono">reports/</code>
        </p>
      </CardContent>
    </Card>
  );
}

const chartTooltip = { contentStyle: { borderRadius: 10, border: "1px solid var(--border)", background: "var(--popover)", color: "var(--popover-foreground)", fontSize: 12 } };

function Charts({ run }: { run: Run }) {
  const queues = useMemo(() => {
    const c: Record<string, number> = {};
    run.results.forEach((r) => (c[r.queue ?? "–"] = (c[r.queue ?? "–"] ?? 0) + 1));
    return Object.entries(c).map(([queue, letters]) => ({ queue, letters })).sort((x, y) => y.letters - x.letters);
  }, [run]);
  const perLetter = run.results.map((r) => ({ doc: r.document_id.replace("DOC-", ""), input: r.input_tokens, output: r.output_tokens, steps: r.steps }));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Where the letters went" description="Work queues that received a work item" />
        <CardContent>
          <div className="h-64">
            <ResponsiveContainer>
              <BarChart data={queues} layout="vertical" margin={{ left: 8, right: 16 }}>
                <CartesianGrid horizontal={false} stroke="var(--border)" />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 12, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="queue" width={140} tick={{ fontSize: 12, fill: "var(--foreground)" }} axisLine={false} tickLine={false} />
                <Tooltip {...chartTooltip} cursor={{ fill: "var(--muted)" }} formatter={(v: number, _n, p: any) => [`${v} letters`, QUEUE_HELP[p.payload.queue] ?? ""]} />
                <Bar dataKey="letters" radius={[0, 6, 6, 0]} barSize={18}>
                  {queues.map((q) => <Cell key={q.queue} fill={q.queue === "Human Review" ? "var(--chart-2)" : "var(--chart-1)"} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader title="Tokens per letter" description="Input and output tokens across each letter's model calls (limit: 20,000 per letter)" />
        <CardContent>
          <div className="h-64">
            <ResponsiveContainer>
              <BarChart data={perLetter} margin={{ left: -12, right: 8 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="doc" tick={{ fontSize: 12, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 12, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
                <Tooltip {...chartTooltip} cursor={{ fill: "var(--muted)" }} labelFormatter={(l) => `DOC-${l}`} />
                <Bar dataKey="input" stackId="t" name="Input tokens" fill="var(--chart-1)" />
                <Bar dataKey="output" stackId="t" name="Output tokens" fill="var(--chart-3)" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default function Dashboard() {
  const { summary, startRun, running, canOperate } = useStore();
  const run = summary?.run ?? null;
  const ev = summary?.eval ?? null;
  return (
    <div className="space-y-5">
      <PageHeader
        icon={ChartPieSlice}
        accent="overview"
        title="Denial triage dashboard"
        description="Payer denial letters arrive as documents. An AI agent reads each one, finds the matching SOP and sends a work item to the right team – without ever seeing patient data: identifiers are swapped for tokens first, and every action is checked against a policy."
        actions={
          <>
            <LinkButton to="/letters" className="bg-card">View letters <ArrowRight /></LinkButton>
            <Button onClick={startRun} disabled={running || !canOperate} title={canOperate ? undefined : "Needs the operator role"}><Play weight="fill" /> {running ? "Running…" : "Run batch"}</Button>
          </>
        }
      >
        <ul className="flex flex-wrap gap-2">
          {["Model never sees raw PHI", "Only catalogue agents run", "One gateway with budgets", "Deny-by-default policy", "Minimum fields released", "Everything audited"].map((r) => (
            <li key={r} className="inline-flex items-center gap-1.5 rounded-full bg-card/80 px-3 py-1 text-xs font-medium ring-1 ring-foreground/10">
              <CheckCircle weight="fill" className="size-3.5 text-emerald-600" /> {r}
            </li>
          ))}
        </ul>
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3"><GettingStarted /></div>
        <div className="lg:col-span-2">{run ? <RunFacts run={run} ev={ev} /> : <Card className="grid h-full place-items-center p-8 text-center text-sm text-muted-foreground">No run yet – click <b>Run batch</b>.</Card>}</div>
      </div>

      {ev && <Scorecard ev={ev} />}
      {run && <Integrity run={run} ev={ev} />}
      <Pipeline run={run} ev={ev} />
      {run && <Charts run={run} />}
    </div>
  );
}
