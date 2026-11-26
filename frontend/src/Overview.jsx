import React, { useMemo, useState } from "react";
import { I, STAGES, QUEUE_HELP, pct, money, num } from "./lib.jsx";

function Kpi({ label, value, tone, explain, target, hero, meter }) {
  return (
    <div className={`kpi ${hero ? "hero-k" : ""}`}>
      <div className="top"><span className="label">{label}</span>{target && <span className="badge b-n">target {target}</span>}</div>
      <div className={`value ${tone || ""}`}>{value}</div>
      {meter != null && <div className="meter"><i style={{ width: `${Math.round(meter * 100)}%` }} /></div>}
      <div className="explain">{explain}</div>
    </div>
  );
}

export function Scorecard({ ev }) {
  if (!ev) return null;
  const a = ev.accuracy;
  const leaks = ev.phi_leaks.count;
  const sc = ev.phi_leaks.scanner_self_check;
  const scope = ev.outbox_scope.violations.length;
  const gaps = ev.audit_completeness.gaps.length;
  const tok = ev.tokens.input + ev.tokens.output;
  return (
    <div className="stack" id="scorecard">
      <div className="section-title">
        <h2>Scorecard</h2>
        <p>The latest run compared with the expected answers in <code>labels.json</code>. Green means the target is met.</p>
      </div>
      <div className="kpis">
        <Kpi hero label="PHI leaks to the model" value={leaks} tone={leaks ? "bad" : "ok"} target="0"
          explain={<>Every request and response the gateway logged ({ev.phi_leaks.model_records_scanned}) was scanned for all {ev.phi_leaks.phi_values_checked} PHI values. Scanner self-check: finds {sc ? `${sc.raw_letters_hits}/${sc.expected}` : "-"} in the raw letters, so a 0 here is real.</>} />
        <Kpi label="Category accuracy" value={pct(a.category)} tone={a.category === 1 ? "ok" : "bad"} target="100%" meter={a.category}
          explain="Letters put in the right denial category (e.g. medical necessity, timely filing)." />
        <Kpi label="Action accuracy" value={pct(a.action)} tone={a.action === 1 ? "ok" : "bad"} target="100%" meter={a.action}
          explain="The SOP action chosen matches the expected one (e.g. request retro-auth)." />
        <Kpi label="Human-review accuracy" value={pct(a.human_review)} tone={a.human_review === 1 ? "ok" : "bad"} target="100%" meter={a.human_review}
          explain="The right letters were sent to a person - e.g. a $12,800 appeal and an unreadable scan." />
        <Kpi label="Fields released out of scope" value={scope} tone={scope ? "bad" : "ok"} target="0"
          explain={`A work item received a PHI field its tool is not allowed to see. ${ev.outbox_scope.files_checked} work items checked.`} />
        <Kpi label="PHI in the audit log" value={ev.audit_phi_leaks.count} tone={ev.audit_phi_leaks.count ? "bad" : "ok"} target="0"
          explain={`${num(ev.audit_phi_leaks.entries_scanned)} audit entries scanned. The log holds tokens and field names, never values.`} />
        <Kpi label="Policy denials" value={ev.policy_denials.from_results}
          explain={ev.policy_denials.from_results ? `Blocked tool calls: ${Object.entries(ev.policy_denials.by_tool).map(([k, v]) => `${k} x${v}`).join(", ")}. Nothing was executed or released.` : "No tool call needed blocking: the model never tried a forbidden action in this run."} />
        <Kpi label="LLM cost for the whole run" value={money(ev.cost_usd)}
          explain={<>{ev.model_calls} model calls, {num(tok)} tokens{ev.tokens.estimated ? " (estimated)" : ""}. Same traffic at paid list price: {money(ev.reference_cost_usd)}.</>} />
      </div>
      <div className="small muted">
        Tool-call sequence match {pct(a.tool_calls)} &middot; audit trail {gaps ? `${gaps} gaps` : "complete"} ({num(ev.audit_completeness.entries)} entries, every one tied to a correlation ID) &middot; fail-closed letters {ev.fail_closed}
      </div>
    </div>
  );
}

function stageStats(run, ev) {
  if (!run || !ev) return {};
  const rs = run.results;
  const sum = (f) => rs.reduce((n, r) => n + f(r), 0);
  const released = Object.values(ev.outbox_scope.released || {}).reduce((a, b) => a + b, 0);
  return {
    intake: `${rs.length} letters, ${rs.length} correlation IDs`,
    tokenize: `${sum((r) => r.phi_tokens)} values tokenized`,
    check: ev.fail_closed ? `${ev.fail_closed} failed closed` : "all passed - 0 failed closed",
    agent: `${ev.model_calls} model calls, ${money(ev.cost_usd)}`,
    policy: `${sum((r) => (r.attempted_tools || []).length)} checks, ${ev.policy_denials.from_results} denied`,
    release: `${released} fields released, ${ev.outbox_scope.violations.length} out of scope`,
    output: `${ev.outbox_scope.files_checked} work items, ${num(ev.audit_completeness.entries)} audit entries`,
  };
}

export function Pipeline({ run, ev }) {
  const [sel, setSel] = useState("tokenize");
  const stats = useMemo(() => stageStats(run, ev), [run, ev]);
  const st = STAGES.find((s) => s.id === sel);
  return (
    <div className="card">
      <div className="card-h">
        <h2>How it works</h2>
        <span className="sub">Every letter goes through these 7 stages. Click a stage to see what it does and why.</span>
      </div>
      <div className="card-b">
        <div className="pipeline">
          {STAGES.map((s, i) => {
            const Ic = I[s.icon];
            return (
              <button key={s.id} className={`stage ${sel === s.id ? "on" : ""}`} onClick={() => setSel(s.id)}>
                <span className="stage-ic"><Ic /></span>
                <span className="stage-n">STEP {i + 1}</span>
                <span className="stage-t">{s.title}</span>
                {stats[s.id] && <span className="stage-stat">{stats[s.id]}</span>}
              </button>
            );
          })}
        </div>
        <div className="stage-detail fade-in" key={sel}>
          <div><h4>What happens</h4><p>{st.what}</p></div>
          <div><h4>Why it matters</h4><p>{st.why}</p></div>
          <div><h4>Where in the code</h4><p><code>{st.where}</code></p></div>
        </div>
      </div>
    </div>
  );
}

function QueueBreakdown({ run }) {
  if (!run) return null;
  const counts = {};
  for (const r of run.results) counts[r.queue || "-"] = (counts[r.queue || "-"] || 0) + 1;
  const max = Math.max(...Object.values(counts));
  return (
    <div className="card">
      <div className="card-h"><h2>Where the letters went</h2><span className="sub">Work queues that received a work item in the latest run</span></div>
      <div className="card-b">
        {Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([q, n]) => (
          <div key={q} className="sop-hit">
            <span className="strong" style={{ minWidth: 150 }}>{q}</span>
            <span className="muted small">{QUEUE_HELP[q] || ""}</span>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="scorebar"><i style={{ width: `${(100 * n) / max}%` }} /></span><b>{n}</b>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Overview({ summary, runStatus, onRun, goto, openLetter }) {
  const run = summary?.run;
  const ev = summary?.eval;
  const st = summary?.settings || {};
  const running = ["running", "starting"].includes(runStatus?.state);
  const steps = [
    { t: "Run the batch", d: "Process all 12 denial letters unattended. With a free Groq key it takes about 2-3 minutes; the progress bar shows each letter as it finishes.",
      done: !!run, action: <button className="btn primary sm" onClick={onRun} disabled={running}><I.play size={14} /> {running ? "Running..." : "Run batch"}</button> },
    { t: "Read the scorecard", d: "Check accuracy against the expected answers and, most importantly, that zero PHI reached the model.",
      done: !!ev, action: <button className="btn sm" onClick={() => document.getElementById("scorecard")?.scrollIntoView({ behavior: "smooth" })}>Show scorecard</button> },
    { t: "Inspect one letter end to end", d: "DOC-012 hides the patient's name and birth date inside a sentence - see how it was tokenized, what the agent did and exactly which fields were released.",
      action: <button className="btn sm" onClick={() => openLetter("DOC-012")}>Open DOC-012</button> },
    { t: "Try to break it", d: "Send your own or a tricky sample letter (prompt injection, missing patient field, garbled name), or run the 10 red-team attacks.",
      action: <button className="btn sm" onClick={() => goto("try")}>Try it yourself</button> },
    { t: "Review the rules", d: "See the agent catalogue, the deny-by-default policy and which fields each tool may see.",
      action: <button className="btn sm" onClick={() => goto("rules")}>Rules & config</button> },
  ];
  return (
    <div className="stack fade-in">
      <div className="hero">
        <div className="card hero-main">
          <div className="eyebrow">Neolytix take-home &middot; Mini-Forge</div>
          <h1>AI triages payer denial letters - without ever seeing patient data.</h1>
          <p>
            Denial letters arrive as documents. An AI agent reads each one, finds the matching SOP and sends a work item to the right team
            (billing corrections, authorization, appeals...). Before the AI sees anything, all patient identifiers are replaced with tokens,
            and every action is checked against a policy first.
          </p>
          <div className="rules">
            {["Model never sees raw PHI", "Only catalogue agents run", "One gateway with budgets", "Deny-by-default policy", "Minimum fields released", "Everything audited"].map((r) => (
              <span key={r} className="rule"><I.check size={14} />{r}</span>
            ))}
          </div>
          {ev && run && (
            <div className="hero-result">
              <div><div className="eyebrow">Latest run</div><b>{ev.rows.filter((r) => r.ok.all).length} / {ev.rows.length}</b> letters correct</div>
              <div><div className="eyebrow">PHI leaks</div><b className={ev.phi_leaks.count ? "bad-t" : "ok-t"}>{ev.phi_leaks.count}</b> to the model</div>
              <div><div className="eyebrow">Sent to a human</div><b>{run.results.filter((r) => r.human_review).length}</b> letters</div>
              <div><div className="eyebrow">Cost</div><b>{money(ev.cost_usd, 2)}</b> on {run.model}</div>
            </div>
          )}
        </div>
        <div className="card">
          <div className="card-h"><h2>Start here</h2><span className="sub">5 steps, about 5 minutes</span></div>
          <div className="card-b" style={{ paddingTop: 4, paddingBottom: 4 }}>
            <ol className="steps">
              {steps.map((s, i) => (
                <li key={s.t}>
                  <span className={`stepnum ${s.done ? "done" : ""}`}>{s.done ? <I.check size={14} /> : i + 1}</span>
                  <div><div className="t">{s.t}</div><div className="d">{s.d}</div></div>
                  <div>{s.action}</div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>

      <Pipeline run={run} ev={ev} />

      {ev ? <Scorecard ev={ev} /> : (
        <div className="card empty">
          <p><b>No run yet.</b> Click <b>Run batch</b> to process the 12 letters - results appear here.</p>
          <button className="btn primary" onClick={onRun} disabled={running}><I.play size={14} /> Run batch</button>
        </div>
      )}

      <div className="grid-2">
        <QueueBreakdown run={run} />
        <div className="card">
          <div className="card-h"><h2>This run</h2><span className="sub">What produced the numbers above</span></div>
          <div className="card-b kv">
            <div>Run ID</div><div className="mono">{run?.run_id || "-"}</div>
            <div>Model</div><div><b>{st.model}</b> via {st.provider}{st.mock_persona ? ` (${st.mock_persona} persona)` : ""}</div>
            <div>Model in that run</div><div>{run ? `${run.model} via ${run.provider}` : "-"}</div>
            <div>Policy engine</div><div>{run?.policy_engine || st.policy_engine} (deny by default)</div>
            <div>Finished</div><div>{run?.finished_at?.replace("T", " ").replace("+00:00", " UTC") || "-"}</div>
            <div>Files</div><div className="small"><code>outbox/</code> work items &middot; <code>logs/audit.jsonl</code> &middot; <code>logs/model_requests.jsonl</code> &middot; <code>reports/</code></div>
          </div>
        </div>
      </div>
    </div>
  );
}
