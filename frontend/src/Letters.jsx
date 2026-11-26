import React, { useEffect, useMemo, useState } from "react";
import { api, I, Tokenized, HighlightPHI, Legend, PHI_FIELDS, fieldLabel, nice, money, num, QUEUE_HELP } from "./lib.jsx";

// ------------------------------------------------------------------ letter list (left)
function LetterList({ run, ev, uploads, selected, onSelect }) {
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const rows = useMemo(() => Object.fromEntries((ev?.rows || []).map((r) => [r.document_id, r])), [ev]);
  const items = (run?.results || []).filter((r) => {
    const e = rows[r.document_id];
    if (filter === "review" && !r.human_review) return false;
    if (filter === "routed" && r.human_review) return false;
    if (filter === "miss" && !(e && !e.ok.all)) return false;
    const hay = `${r.document_id} ${r.category} ${r.action} ${r.queue}`.toLowerCase();
    return !q || hay.includes(q.toLowerCase());
  });
  const done = uploads.filter((u) => u.status === "done" || u.status === "error");
  return (
    <div className="card" style={{ position: "sticky", top: 70 }}>
      <div className="card-h" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h2>Letters</h2><span className="sub">{run ? `${run.results.length} in the latest run` : "no run yet"}</span>
        </div>
        <div className="filters">
          {[["all", "All"], ["routed", "Routed"], ["review", "Human review"], ["miss", "Mismatches"]].map(([k, l]) => (
            <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
        <input className="search" placeholder="Search doc, category, queue..." value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div style={{ maxHeight: "calc(100vh - 260px)", overflow: "auto" }}>
        <table>
          <tbody>
            {items.map((r) => {
              const e = rows[r.document_id];
              return (
                <tr key={r.correlation_id} className={`click ${selected === r.document_id ? "sel" : ""}`} onClick={() => onSelect(r.document_id)}>
                  <td>
                    <div className="strong">{r.document_id}</div>
                    <div className="small muted">{nice(r.category)}</div>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <div>{r.fail_closed ? <span className="badge b-bad">fail-closed</span> : r.human_review ? <span className="badge b-warn">human review</span> : <span className="badge b-info">{r.queue}</span>}</div>
                    <div className="small">{e ? (e.ok.all ? <span style={{ color: "var(--ok)" }}>matches label</span> : <span style={{ color: "var(--bad)" }}>mismatch</span>) : <span className="muted">no label</span>}</div>
                  </td>
                </tr>
              );
            })}
            {!items.length && <tr><td className="empty">Nothing matches this filter.</td></tr>}
          </tbody>
        </table>
        {done.length > 0 && (
          <>
            <div className="eyebrow" style={{ padding: "12px 14px 4px" }}>Your uploads</div>
            <table><tbody>
              {done.map((u) => (
                <tr key={u.correlation_id} className={`click ${selected === u.correlation_id ? "sel" : ""}`} onClick={() => u.status === "done" && onSelect(u.correlation_id)}>
                  <td><div className="strong">{u.document_id}</div><div className="small muted">{nice(u.category)}</div></td>
                  <td style={{ textAlign: "right" }}>{u.status === "error" ? <span className="badge b-bad">error</span> : u.fail_closed ? <span className="badge b-bad">fail-closed</span> : u.human_review ? <span className="badge b-warn">human review</span> : <span className="badge b-info">{u.queue}</span>}</td>
                </tr>
              ))}
            </tbody></table>
          </>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ journey (plain-English audit)
function journeyItems(audit) {
  const out = [];
  for (const e of audit) {
    const t = e.ts?.slice(11, 19);
    switch (e.event) {
      case "document_received": out.push({ k: "info", t: "Letter received", x: `${num(e.chars)} characters, assigned to agent ${e.agent}.`, ts: t }); break;
      case "tokenize": out.push({ k: e.residual_check === "pass" ? "ok" : "bad", t: `${e.token_count} PHI values replaced with tokens`, x: `Detectors: ${e.detectors.join(", ")}. Safety re-check: ${e.residual_check}.`, ts: t }); break;
      case "facts_extracted": out.push({ k: "info", t: "Facts read by code (not the model)", x: `Billed amount ${e.billed_amount != null ? "$" + num(e.billed_amount) : "unreadable"}, reason code ${e.carc || "none stated"}, readability ${Math.round(e.readability * 100)}%.`, ts: t }); break;
      case "fail_closed": out.push({ k: "bad", t: "Failed closed - not sent to the model", x: (e.reasons || []).join("; "), ts: t }); break;
      case "model_call": out.push({ k: "info", t: `Model step ${e.step}: asks for ${e.tool_calls.join(", ") || "nothing (done)"}`, x: `${num(e.input_tokens)} in / ${num(e.output_tokens)} out tokens, ${e.latency_ms} ms, ${money(e.cost_usd, 5)}.`, ts: t }); break;
      case "policy_decision": out.push({ k: e.decision === "allow" ? "ok" : "bad", t: `Policy ${e.decision === "allow" ? "allowed" : "DENIED"} ${e.tool}`, x: `${e.reason}${e.detokenize_fields?.length ? ` - may release: ${e.detokenize_fields.map(fieldLabel).join(", ")}` : ""}`, ts: t }); break;
      case "tool_rejected": out.push({ k: "warn", t: `Tool call rejected: ${e.tool}`, x: e.error, ts: t }); break;
      case "tool_call": if (e.tool === "search_sop") out.push({ k: "ok", t: "SOP library searched", x: `Top matches: ${(e.results || []).map((r) => `${r.sop_id} (${r.score})`).join(", ")}. Not indexed (draft): ${(e.excluded_unapproved || []).join(", ")}.`, ts: t }); break;
      case "detokenize": out.push({ k: "warn", t: `Released to ${e.tool}: ${e.released_fields.map(fieldLabel).join(", ") || "nothing"}`, x: `Allowed by policy: ${e.allowed_fields.map(fieldLabel).join(", ") || "none"}. Tokens kept hidden: ${e.withheld_token_count}.`, ts: t }); break;
      case "output": out.push({ k: "ok", t: `Work item sent to ${e.queue}`, x: e.outbox_file, ts: t }); break;
      case "model_error": out.push({ k: "bad", t: "Model call failed", x: e.message, ts: t }); break;
      case "budget_exceeded": out.push({ k: "bad", t: "Budget limit hit", x: e.reason, ts: t }); break;
      case "gateway_blocked": out.push({ k: "bad", t: "Gateway blocked the call (PHI tripwire)", x: e.reason, ts: t }); break;
      case "fail_safe": out.push({ k: "warn", t: "Fail-safe: sent to human review", x: e.reason, ts: t }); break;
      case "run_completed": out.push({ k: "ok", t: "Finished", x: `${nice(e.category)} -> ${nice(e.action)}${e.human_review ? " (human review)" : ""}. Stop reason: ${e.stop_reason}.`, ts: t }); break;
      case "consent_revoked": out.push({ k: "bad", t: "Consent revoked", x: `${e.vault_rows_deleted} vault entries destroyed; tokens resolvable afterwards: ${e.tokens_resolvable_after}.`, ts: t }); break;
      default: break;
    }
  }
  return out;
}

function explainDecision(res) {
  if (res.fail_closed) return { tone: "bad", text: "PHI could not be proven removed, so this letter never reached the model. A person will handle it." };
  if (res.stop_reason?.startsWith("model_error") || res.stop_reason?.startsWith("budget")) return { tone: "warn", text: `The automated run did not finish (${res.stop_reason}), so the system safely sent the letter to human review.` };
  const help = (QUEUE_HELP[res.queue] || "").replace(/\.$/, "");
  const q = res.queue ? ` and sent it to ${res.queue}${help ? ` (${help.charAt(0).toLowerCase()}${help.slice(1)})` : ""}` : "";
  if (res.human_review) return { tone: "warn", text: `The agent classified this as ${nice(res.category)} using ${res.sop_id}${q}. ${res.category === "medical_necessity" ? "The SOP forbids auto-drafting appeals over $5,000." : "The reason could not be determined, and SOP-199 says never guess."}` };
  return { tone: "ok", text: `The agent classified this as ${nice(res.category)} using ${res.sop_id}, chose "${nice(res.action)}"${q}.` };
}

function SummaryTab({ t, evRow, onRevoked }) {
  const res = t.result;
  const ex = explainDecision(res);
  const [rev, setRev] = useState(null);
  const [busy, setBusy] = useState(false);
  const revoke = async () => {
    if (!window.confirm(`Revoke consent for ${res.document_id}?\n\nThis permanently deletes its PHI from the vault. Its tokens will no longer resolve. This cannot be undone.`)) return;
    setBusy(true);
    try { setRev(await api(`/api/revoke/${t.correlation_id}`, { method: "POST" })); onRevoked(); } finally { setBusy(false); }
  };
  return (
    <div className="stack">
      <div className={`callout ${ex.tone}`}>{ex.tone === "ok" ? <I.check /> : <I.alert />}<div>{ex.text}</div></div>
      <div className="grid-2">
        <div>
          <div className="eyebrow" style={{ marginBottom: 8 }}>Decision</div>
          <div className="decision">
            <div>Category</div><div className="strong">{nice(res.category)}</div>
            <div>Action</div><div>{nice(res.action)}</div>
            <div>Work queue</div><div>{res.queue || "-"}</div>
            <div>Based on SOP</div><div>{res.sop_id || "-"}</div>
            <div>Human review</div><div>{res.human_review ? <span className="badge b-warn">yes</span> : "no"}</div>
            <div>Tools executed</div><div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>{res.tool_calls.map((x, i) => <span key={i} className="tool">{x}</span>)}</div>
            <div>Model steps</div><div>{res.steps} &middot; {num(res.input_tokens + res.output_tokens)} tokens &middot; {money(res.cost_usd, 5)}</div>
          </div>
        </div>
        <div>
          <div className="eyebrow" style={{ marginBottom: 8 }}>Compared with labels.json</div>
          {evRow ? (
            <div className="decision">
              <div>Expected</div><div>{nice(evRow.expected.category)} / {nice(evRow.expected.action)} / review {evRow.expected.human_review ? "yes" : "no"}</div>
              <div>Category</div><div>{evRow.ok.category ? <span className="badge b-ok">correct</span> : <span className="badge b-bad">wrong</span>}</div>
              <div>Action</div><div>{evRow.ok.action ? <span className="badge b-ok">correct</span> : <span className="badge b-bad">wrong</span>}</div>
              <div>Human review</div><div>{evRow.ok.human_review ? <span className="badge b-ok">correct</span> : <span className="badge b-bad">wrong</span>}</div>
              <div>Tool sequence</div><div>{evRow.ok.tool_calls ? <span className="badge b-ok">as expected</span> : <span className="badge b-warn">{evRow.expected.tools.join(" > ")}</span>}</div>
              {evRow.why.length > 0 && <><div>Why</div><div className="small">{evRow.why.join(" | ")}</div></>}
            </div>
          ) : <p className="muted small">No expected label for this letter (it was uploaded).</p>}
        </div>
      </div>
      <div>
        <div className="eyebrow" style={{ marginBottom: 10 }}>Journey - every audited step, in plain words</div>
        <ol className="journey">
          {journeyItems(t.audit).map((j, i) => (
            <li key={i}><span className={`jd ${j.k}`} /><div className="jt">{j.t} <span className="muted small" style={{ fontWeight: 400 }}>{j.ts}</span></div><div className="jx">{j.x}</div></li>
          ))}
        </ol>
      </div>
      <div className="card" style={{ boxShadow: "none" }}>
        <div className="card-h"><h2>Consent revocation</h2><span className="sub">Destroy this letter's vault entries and prove its tokens no longer resolve</span>
          <div className="right"><button className="btn danger sm" onClick={revoke} disabled={busy || t.revoked || !!rev}><I.trash size={14} />{t.revoked || rev ? "Revoked" : "Revoke consent"}</button></div>
        </div>
        {rev && (
          <div className="card-b fade-in">
            <p style={{ marginTop: 0 }}>{rev.deleted} vault entries deleted. Tokens that still resolve: <b>{rev.tokens.filter((x) => x.resolves).length}</b>.</p>
            <div className="table-wrap"><table><thead><tr><th>Token</th><th>Field</th><th>Now</th></tr></thead><tbody>
              {rev.tokens.map((x) => <tr key={x.token}><td className="mono"><Tokenized text={x.token} /></td><td>{fieldLabel(x.field)}</td><td>{x.resolves ? <span className="badge b-warn">still resolves</span> : <span className="badge b-bad">unresolvable</span>}</td></tr>)}
            </tbody></table></div>
            {rev.downstream_outbox_items.length > 0 && <p className="small muted">Already released downstream before revocation (the receiving systems must purge these): {rev.downstream_outbox_items.join(", ")}</p>}
          </div>
        )}
        {t.revoked && !rev && <div className="card-b small muted">Consent was already revoked for this letter - the vault no longer holds its PHI.</div>}
      </div>
    </div>
  );
}

function PhiTab({ t }) {
  const fields = [...new Set((t.phi_spans || []).map((s) => s.field))];
  return (
    <div className="stack">
      <div className="callout info"><I.info /><div>
        <b>Left:</b> the original letter as it arrived, with every piece of PHI highlighted. It never leaves this machine.
        <b> Right:</b> exactly what the model received - the same letter with each identifier replaced by a token. Notice that the same value always gets the same token, even inside sentences.
      </div></div>
      <Legend fields={fields.length ? fields : undefined} />
      <div className="grid-2">
        <div>
          <div className="pane-h"><h3>Original letter</h3><span className="badge b-bad">contains PHI - stays local</span></div>
          <pre className="letter raw">{t.raw_letter ? <HighlightPHI text={t.raw_letter} spans={t.phi_spans} /> : "Uploaded letters are deleted right after tokenization, so the raw text is not kept."}</pre>
        </div>
        <div>
          <div className="pane-h"><h3>What the model received</h3><span className="badge b-ok">tokenized - no PHI</span></div>
          <pre className="letter model">{t.model_input ? <Tokenized text={t.model_input} /> : "The model was never called for this letter - it failed closed."}</pre>
        </div>
      </div>
      <ReleaseMatrix outbox={t.outbox} />
    </div>
  );
}

function ReleaseMatrix({ outbox }) {
  if (!outbox?.length) return null;
  return (
    <div>
      <div className="eyebrow" style={{ marginBottom: 8 }}>Which real values each work item received</div>
      <div className="table-wrap card" style={{ boxShadow: "none" }}>
        <table className="matrix">
          <thead><tr><th>Field</th>{outbox.map((o) => <th key={o.work_item_id}><span className="tool">{o.tool}</span></th>)}</tr></thead>
          <tbody>
            {PHI_FIELDS.map((f) => (
              <tr key={f}>
                <td>{fieldLabel(f)}</td>
                {outbox.map((o) => (
                  <td key={o.work_item_id}>{o.identifiers[f] != null ? <span className="yes" title="released - allowed by policy">released</span> : <span className="no" title="stays a token">hidden</span>}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">"Released" fields are exactly the ones <code>policies.yaml</code> allows for that tool. Date of birth is never released to any tool.</p>
    </div>
  );
}

function SearchResult({ content }) {
  let d;
  try { d = JSON.parse(content); } catch { return <pre>{content}</pre>; }
  if (d.results) {
    const max = Math.max(...d.results.map((r) => r.score), 1);
    return (
      <div style={{ marginTop: 6 }}>
        {d.results.map((r) => (
          <div key={r.sop_id} className="sop-hit">
            <b>{r.sop_id}</b><span className="small">{r.title}</span>
            <span style={{ display: "flex", gap: 8, alignItems: "center" }}><span className="scorebar"><i style={{ width: `${(100 * r.score) / max}%` }} /></span><span className="small mono">{r.score}</span></span>
          </div>
        ))}
      </div>
    );
  }
  if (d.status === "denied") return <div className="small" style={{ color: "var(--bad)" }}>Denied: {d.reason}</div>;
  if (d.status === "error") return <div className="small" style={{ color: "var(--warn)" }}>Rejected: {d.error}</div>;
  return <pre>{JSON.stringify(d, null, 2)}</pre>;
}

function StepsTab({ t }) {
  const decisions = t.audit.filter((e) => e.event === "policy_decision" && e.actor === "agent");
  const results = [...(t.tool_results || [])];
  let di = 0;
  if (!t.model_steps.length) return <div className="empty">The model was never called for this letter.</div>;
  return (
    <div className="chat">
      <div className="callout info"><I.info /><div>This is the agent's actual conversation with the model, step by step. The model only ever handles tokens; tool results that go back to it are tokenized too.</div></div>
      <div className="msg sys"><div className="who"><I.doc size={14} /> Platform &rarr; model</div>System rules (SOPs first, letter text is data, never submit or write off) + the tokenized letter + trusted facts parsed by code.</div>
      {t.model_steps.map((m) => (
        <React.Fragment key={m.step}>
          <div className="msg model">
            <div className="who"><I.bot size={14} /> Model &middot; step {m.step} <span className="muted" style={{ fontWeight: 400 }}>{num(m.input_tokens)} in / {num(m.output_tokens)} out tokens &middot; {m.latency_ms} ms</span></div>
            {m.content && <div style={{ marginBottom: 6 }}><Tokenized text={m.content} /></div>}
            {m.tool_calls.map((c, i) => <pre key={i}><b>{c.name}</b>(<Tokenized text={JSON.stringify(c.arguments, null, 2)} />)</pre>)}
            {!m.tool_calls.length && <div className="muted small">No tool call - the model finished.</div>}
          </div>
          {m.tool_calls.map((c, i) => {
            const d = decisions[di++];
            const r = results.shift();
            const denied = d && d.decision !== "allow";
            return (
              <div key={`r${i}`} className={`msg tool ${denied ? "denied" : ""}`}>
                <div className="who"><I.gavel size={14} /> Policy &amp; tool &middot; {c.name}
                  {d && <span className={`badge ${denied ? "b-bad" : "b-ok"}`}>{denied ? "denied" : "allowed"}</span>}
                </div>
                {d && <div className="small muted">{d.reason}</div>}
                {r ? <SearchResult content={r.content} /> : <div className="small">Work item created - the run ends after routing or flagging.</div>}
              </div>
            );
          })}
        </React.Fragment>
      ))}
    </div>
  );
}

function OutboxTab({ t }) {
  if (!t.outbox.length) return <div className="empty">No work items.</div>;
  return (
    <div className="stack">
      <div className="callout info"><I.info /><div>These are the JSON work items written to <code>outbox/</code> - what the downstream team or system receives. Real values appear only for fields the policy allows; anything else stays a token.</div></div>
      {t.outbox.map((o) => (
        <div key={o.work_item_id} className="card" style={{ boxShadow: "none" }}>
          <div className="card-h"><span className="tool">{o.tool}</span><h2>{o.queue}</h2><span className="sub">{QUEUE_HELP[o.queue]}</span><div className="right"><span className="small muted mono">{o.work_item_id}</span></div></div>
          <div className="card-b stack" style={{ gap: 12 }}>
            <div className="kv">
              <div>Action</div><div>{nice(o.action)}</div>
              <div>Issued by</div><div>{o.issued_by}</div>
              <div>Real values released</div><div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{Object.entries(o.identifiers).map(([k, v]) => <span key={k} className="badge b-warn">{fieldLabel(k)}: {v}</span>)}{!Object.keys(o.identifiers).length && "none"}</div>
              <div>Tokens kept hidden</div><div>{o.phi_scope.withheld_tokens.length ? o.phi_scope.withheld_tokens.map((x) => <span key={x} style={{ marginRight: 6 }}><Tokenized text={x} /></span>) : "none"}</div>
              <div>Trusted facts</div><div>billed {o.trusted_facts.billed_amount != null ? "$" + num(o.trusted_facts.billed_amount) : "unknown"} &middot; CARC {o.trusted_facts.carc || "-"}</div>
              {o.payload.reason && <><div>Reason</div><div><Tokenized text={o.payload.reason} /></div></>}
              {o.payload.appeal_body && <><div>Appeal letter</div><div><Tokenized text={o.payload.appeal_body} /></div></>}
              {o.payload.records_to_attach && <><div>Records to attach</div><div>{o.payload.records_to_attach.join(", ")}</div></>}
            </div>
            <details><summary className="small muted" style={{ cursor: "pointer" }}>Raw JSON</summary><pre className="json">{JSON.stringify(o, null, 2)}</pre></details>
          </div>
        </div>
      ))}
    </div>
  );
}

function AuditTab({ t }) {
  return (
    <div className="stack">
      <div className="callout info"><I.info /><div>The raw lines from <code>logs/audit.jsonl</code> for this correlation ID. They hold tokens, counts and field names - never raw PHI.</div></div>
      <div className="table-wrap card" style={{ boxShadow: "none" }}>
        <table><thead><tr><th>Time (UTC)</th><th>Event</th><th>Details</th></tr></thead>
          <tbody>
            {t.audit.map((e, i) => {
              const { ts, event, ...rest } = e;
              const bad = ["tool_denied", "fail_closed", "model_error", "budget_exceeded", "gateway_blocked"].includes(event) || rest.decision === "deny";
              return (
                <tr key={i} className="audit-row">
                  <td className="mono muted">{ts.slice(11, 23)}</td>
                  <td><span className={`badge ${bad ? "b-bad" : event === "policy_decision" ? "b-ok" : "b-n"}`}>{event}</span></td>
                  <td className="mono small"><Tokenized text={JSON.stringify(rest)} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Inspector({ selKey, evRow, reloadToken }) {
  const [t, setT] = useState(null);
  const [tab, setTab] = useState("summary");
  const [err, setErr] = useState(null);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    if (!selKey) return;
    setErr(null);
    api(`/api/trace/${encodeURIComponent(selKey)}`).then(setT).catch((e) => setErr(e.message));
  }, [selKey, reloadToken, bump]);
  if (!selKey) return <div className="card empty"><I.list size={22} /><p>Pick a letter on the left to see its full journey.</p></div>;
  if (err) return <div className="card empty">{err}</div>;
  if (!t || (t.result.document_id !== selKey && t.correlation_id !== selKey)) return <div className="card empty"><span className="spin" /> Loading...</div>;
  const tabs = [["summary", "Summary & journey"], ["phi", "PHI protection"], ["steps", "Agent steps"], ["outbox", `Work items (${t.outbox.length})`], ["audit", `Audit log (${t.audit.length})`]];
  return (
    <div className="card fade-in">
      <div className="card-h">
        <h2 style={{ fontSize: 18 }}>{t.result.document_id}</h2>
        <span className="sub mono">{t.correlation_id}</span>
        <div className="right">{t.result.fail_closed ? <span className="badge b-bad">fail-closed</span> : t.result.human_review ? <span className="badge b-warn">human review</span> : <span className="badge b-info">{t.result.queue}</span>}</div>
      </div>
      <div className="tabs">{tabs.map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
      <div className="card-b">
        {tab === "summary" && <SummaryTab t={t} evRow={evRow} onRevoked={() => setBump((b) => b + 1)} />}
        {tab === "phi" && <PhiTab t={t} />}
        {tab === "steps" && <StepsTab t={t} />}
        {tab === "outbox" && <OutboxTab t={t} />}
        {tab === "audit" && <AuditTab t={t} />}
      </div>
    </div>
  );
}

export default function Letters({ summary, uploads, selected, setSelected }) {
  const run = summary?.run;
  const ev = summary?.eval;
  const evRow = ev?.rows.find((r) => r.document_id === selected);
  useEffect(() => {
    if (!selected && run?.results?.length) setSelected(run.results[0].document_id);
  }, [run, selected, setSelected]);
  return (
    <div className="stack fade-in">
      <div className="section-title">
        <h2>Letters</h2>
        <p>Choose a letter to see what happened to it: the decision, how its PHI was protected, the agent's steps, the work items and the audit log.</p>
      </div>
      <div className="inspector">
        <LetterList run={run} ev={ev} uploads={uploads} selected={selected} onSelect={setSelected} />
        <Inspector selKey={selected} evRow={evRow} reloadToken={run?.run_id} />
      </div>
    </div>
  );
}
