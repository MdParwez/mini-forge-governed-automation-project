// Shared helpers, icons and plain-language copy for the dashboard.
import React from "react";

export async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    let msg = await r.text();
    try { msg = JSON.parse(msg).detail || msg; } catch { /* keep text */ }
    throw new Error(msg);
  }
  return r.json();
}

export const pct = (x) => (x == null ? "-" : `${Math.round(x * 100)}%`);
export const money = (x, d = 4) => `$${(x || 0).toFixed(d)}`;
export const num = (x) => (x == null ? "-" : Number(x).toLocaleString());
export const nice = (s) => (s ? String(s).replaceAll("_", " ") : "-");

// ---------------------------------------------------------------- PHI fields
export const FIELDS = {
  patient_name: { label: "Patient name", color: "var(--f-patient)" },
  date_of_birth: { label: "Date of birth", color: "var(--f-dob)" },
  member_id: { label: "Member ID", color: "var(--f-member)" },
  claim_number: { label: "Claim number", color: "var(--f-claim)" },
  date_of_service: { label: "Date of service", color: "var(--f-dos)" },
  date: { label: "Other date", color: "var(--f-date)" },
};
export const PHI_FIELDS = ["patient_name", "date_of_birth", "member_id", "claim_number", "date_of_service"];
export const fieldColor = (f) => (FIELDS[f] || { color: "var(--f-other)" }).color;
export const fieldLabel = (f) => (FIELDS[f] || { label: nice(f) }).label;

const TOKEN_RE = /\[([A-Z_]+)_[0-9a-f]{6}\]/g;
export const tokenField = (tok) => tok.replace(/^\[|_[0-9a-f]{6}\]$/g, "").toLowerCase();

/** Render text with [FIELD_abc123] tokens shown as coloured pills. */
export function Tokenized({ text }) {
  if (!text) return null;
  const out = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const f = m[1].toLowerCase();
    out.push(<mark key={m.index} className="tok" style={{ "--c": fieldColor(f) }} title={`${fieldLabel(f)} - token, the real value stays in the vault`}>{m[0]}</mark>);
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

/** Render raw text with known PHI values highlighted by field. */
export function HighlightPHI({ text, spans }) {
  if (!text) return null;
  const marks = [];
  for (const s of spans || []) {
    const v = s.value.toLowerCase();
    if (!v) continue;
    let i = text.toLowerCase().indexOf(v);
    while (i !== -1) { marks.push({ start: i, end: i + v.length, field: s.field }); i = text.toLowerCase().indexOf(v, i + v.length); }
  }
  marks.sort((a, b) => a.start - b.start || b.end - a.end);
  const out = [];
  let pos = 0;
  for (const m of marks) {
    if (m.start < pos) continue;
    out.push(text.slice(pos, m.start));
    out.push(<mark key={m.start} className="phi" style={{ "--c": fieldColor(m.field) }} title={`PHI: ${fieldLabel(m.field)}`}>{text.slice(m.start, m.end)}</mark>);
    pos = m.end;
  }
  out.push(text.slice(pos));
  return <>{out}</>;
}

export function Legend({ fields = Object.keys(FIELDS) }) {
  return (
    <div className="legend">
      {fields.map((f) => <span key={f}><i style={{ "--c": fieldColor(f) }} />{fieldLabel(f)}</span>)}
    </div>
  );
}

// ---------------------------------------------------------------- icons (inline SVG, no icon library needed)
const S = ({ children, size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
export const I = {
  doc: (p) => <S {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></S>,
  mask: (p) => <S {...p}><rect x="3" y="11" width="18" height="10" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></S>,
  shield: (p) => <S {...p}><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></S>,
  bot: (p) => <S {...p}><rect x="4" y="8" width="16" height="12" rx="3" /><path d="M12 4v4M9 14h.01M15 14h.01" /></S>,
  gavel: (p) => <S {...p}><path d="M14 4l6 6M12 6l6 6M9 9l6 6M3 21l7-7" /></S>,
  key: (p) => <S {...p}><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3" /></S>,
  inbox: (p) => <S {...p}><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5 5h14l3 7v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z" /></S>,
  list: (p) => <S {...p}><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></S>,
  check: (p) => <S {...p}><path d="M20 6L9 17l-5-5" /></S>,
  x: (p) => <S {...p}><path d="M18 6L6 18M6 6l12 12" /></S>,
  alert: (p) => <S {...p}><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></S>,
  info: (p) => <S {...p}><circle cx="12" cy="12" r="9" /><path d="M12 16v-4M12 8h.01" /></S>,
  play: (p) => <S {...p}><path d="M6 4l14 8-14 8z" /></S>,
  upload: (p) => <S {...p}><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></S>,
  bug: (p) => <S {...p}><rect x="7" y="7" width="10" height="13" rx="5" /><path d="M12 7V4M4 13h3M17 13h3M5 8l2 2M19 8l-2 2M5 19l2-2M19 19l-2-2" /></S>,
  arrow: (p) => <S {...p}><path d="M5 12h14M13 6l6 6-6 6" /></S>,
  search: (p) => <S {...p}><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></S>,
  trash: (p) => <S {...p}><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /></S>,
};

// ---------------------------------------------------------------- the 7 pipeline stages, in plain words
export const STAGES = [
  { id: "intake", icon: "doc", title: "Letter arrives",
    what: "A payer denial letter (plain text) is picked up by the batch runner. It gets a correlation ID that ties every later step together.",
    why: "No chat, no human in the loop: work is processed unattended, and everything about one letter can be traced by one ID.",
    where: "run.py, pipeline.py" },
  { id: "tokenize", icon: "mask", title: "PHI swapped for tokens",
    what: "Patient name, birth date, member ID, claim number and dates are found - in the header and inside sentences - and replaced by tokens like [PATIENT_NAME_3fa9c1]. Real values go to an encrypted local vault.",
    why: "The model must never see raw patient data. It works only with tokens.",
    where: "miniforge/phi.py, vault.py" },
  { id: "check", icon: "shield", title: "Safety check (fail closed)",
    what: "A second, independent scan looks for anything that still resembles PHI - or a patient name it could not find at all.",
    why: "If PHI might remain, the letter is NOT sent to the model. It goes straight to a human. Safe by default.",
    where: "phi.residual_check" },
  { id: "agent", icon: "bot", title: "Agent reads & decides",
    what: "The approved denial_triage agent reads the tokenized letter, searches the SOP library and picks an action. Every model call goes through one gateway that enforces step, token and cost limits.",
    why: "Only catalogue agents run, decisions must cite an approved SOP, and spend is capped per letter.",
    where: "agent.py, gateway.py, sop_index.py" },
  { id: "policy", icon: "gavel", title: "Policy check",
    what: "Before any tool runs, a deny-by-default policy decides if it is allowed (e.g. appeals only for medical necessity up to $5,000). Facts like the billed amount come from code, not from the model.",
    why: "The model cannot talk its way into a forbidden action such as submitting to a payer or writing off a claim.",
    where: "policy.py, policies.yaml / .cedar" },
  { id: "release", icon: "key", title: "Only allowed fields released",
    what: "When a tool is allowed, only the fields that tool may see are turned back into real values (routing gets claim number + date of service, never the name).",
    why: "Least privilege: each downstream system receives the minimum PHI it needs.",
    where: "tools.py (scoped de-tokenization)" },
  { id: "output", icon: "inbox", title: "Work queue + audit",
    what: "The result is written as a work item (JSON) to the right queue, and every step is recorded in an audit log with the correlation ID - with no raw PHI in it.",
    why: "Outputs go to systems, not to a person in a chat, and everything is accountable.",
    where: "outbox/, logs/audit.jsonl" },
];

export const QUEUE_HELP = {
  "Billing Corrections": "Fix the claim and resubmit (or confirm a duplicate was paid).",
  "Authorization": "Check for an existing authorization or request a retro-authorization.",
  "Timely Filing Review": "Look for proof of timely submission.",
  "Appeals": "Send the drafted appeal with clinical records.",
  "Eligibility": "Check for other coverage or bill the right payer.",
  "Human Review": "A person decides - the agent could not or must not.",
};
