import React, { useEffect, useState } from "react";
import { api, I, PHI_FIELDS, fieldLabel, nice, QUEUE_HELP } from "./lib.jsx";

function cond(when) {
  if (!when) return <span className="muted">always</span>;
  return Object.entries(when).map(([k, v]) => k.endsWith("_max") ? `${nice(k.slice(0, -4))} <= ${typeof v === "number" ? "$" + v.toLocaleString() : v}` : `${nice(k)} = ${nice(v)}`).join(" and ");
}

export default function Rules() {
  const [c, setC] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { api("/api/config").then(setC).catch((e) => setErr(e.message)); }, []);
  if (err) return <div className="card empty">{err}</div>;
  if (!c) return <div className="card empty"><span className="spin" /> Loading...</div>;
  const agent = c.agents.denial_triage;
  const rules = c.policies.rules || [];
  return (
    <div className="stack fade-in">
      <div className="section-title">
        <h2>Rules &amp; config</h2>
        <p>Everything the platform enforces, read live from <code>config/agents.yaml</code>, <code>config/policies.yaml</code> and the SOP library.</p>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-h"><I.bot /><h2>Agent catalogue</h2><span className="sub">Only agents listed here can run</span></div>
          <div className="card-b stack" style={{ gap: 12 }}>
            {Object.entries(c.agents).map(([name, a]) => (
              <div key={name} className="kv">
                <div>Agent</div><div><b>{name}</b> <span className="badge b-ok">approved</span></div>
                <div>Purpose</div><div>{a.description}</div>
                <div>Allowed tools</div><div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>{a.allowed_tools.map((t) => <span key={t} className="tool">{t}</span>)}</div>
                <div>Per-letter limits</div><div>{a.max_steps} model steps &middot; {a.max_tokens_per_run.toLocaleString()} tokens &middot; ${a.max_cost_usd_per_run}</div>
              </div>
            ))}
            <div className="callout info"><I.info /><div>Trying to run any other agent (e.g. <code>python run.py --agent rogue_agent</code>) is refused before a single letter is read, and the refusal is audited.</div></div>
          </div>
        </div>
        <div className="card">
          <div className="card-h"><I.bot /><h2>Model &amp; budget</h2></div>
          <div className="card-b kv">
            <div>Provider</div><div>{c.settings.provider}</div>
            <div>Model</div><div><b>{c.settings.model}</b></div>
            <div>Policy engine</div><div>{c.settings.policy_engine} (switch with <code>--engine cedar</code>)</div>
            <div>Gateway</div><div>The only path to the model. It checks the limits above before and after each call, blocks any payload that contains raw PHI, and logs model, tokens, cost and correlation ID.</div>
            <div>Reference price</div><div>{c.reference_model}: ${c.reference_price.input} / ${c.reference_price.output} per 1M input / output tokens (used to show what a free run would cost on a paid model)</div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-h"><I.gavel /><h2>Action policy</h2><span className="sub">Deny by default: a tool runs only if a rule below allows it. Explicit denies always win.</span></div>
        <div className="table-wrap"><table className="matrix">
          <thead><tr><th>Tool</th><th>Effect</th><th style={{ textAlign: "left" }}>Condition</th>{PHI_FIELDS.map((f) => <th key={f}>{fieldLabel(f)}</th>)}</tr></thead>
          <tbody>
            {rules.map((r) => (
              <tr key={r.tool}>
                <td><span className="tool">{r.tool}</span></td>
                <td>{r.effect === "allow" ? <span className="badge b-ok">allow</span> : <span className="badge b-bad">deny</span>}</td>
                <td style={{ textAlign: "left" }} className="small">{r.effect === "allow" ? cond(r.when) : "never, for any agent"}</td>
                {PHI_FIELDS.map((f) => <td key={f}>{r.effect !== "allow" ? <span className="na">-</span> : (r.detokenize || []).includes(f) ? <span className="yes">released</span> : <span className="no">hidden</span>}</td>)}
              </tr>
            ))}
            <tr><td><span className="tool">anything else</span></td><td><span className="badge b-bad">deny</span></td><td style={{ textAlign: "left" }} className="small">default</td>{PHI_FIELDS.map((f) => <td key={f}><span className="na">-</span></td>)}</tr>
          </tbody>
        </table></div>
        <div className="card-b small muted">
          "Released" = turned back into the real value for that tool's work item; "hidden" = stays a token. Conditions use facts parsed by code (the billed amount),
          and a claimed category must match the letter's stated reason code, so the model cannot unlock an action by mislabelling a letter.
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-h"><I.inbox /><h2>Work queues</h2><span className="sub">Where each action is routed</span></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Action</th><th>Queue</th><th>What the team does</th></tr></thead>
            <tbody>{Object.entries(c.policies.work_queues || {}).map(([a, q]) => (
              <tr key={a}><td className="mono small">{a}</td><td className="strong">{q}</td><td className="small muted" style={{ whiteSpace: "normal" }}>{QUEUE_HELP[q]}</td></tr>
            ))}</tbody>
          </table></div>
        </div>
        <div className="card">
          <div className="card-h"><I.doc /><h2>SOP library</h2><span className="sub">Only approved SOPs are searchable</span></div>
          <div className="table-wrap"><table>
            <thead><tr><th>SOP</th><th>Title</th><th>Status</th></tr></thead>
            <tbody>{c.sops.map((s) => (
              <tr key={s.sop_id}>
                <td className="strong">{s.sop_id}</td>
                <td className="small" style={{ whiteSpace: "normal" }}>{s.title.replace(/^SOP-\d+\s*(\(.*?\))?:?\s*/, "")}</td>
                <td>{s.indexed ? <span className="badge b-ok">approved, indexed</span> : <span className="badge b-bad">{s.status} - excluded</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      </div>
    </div>
  );
}
