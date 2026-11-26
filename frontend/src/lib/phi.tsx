import type { ReactNode } from "react";
import { nice } from "./utils";

// One colour per PHI field, so a value in the raw letter and its token share a colour.
export const FIELDS: Record<string, { label: string; color: string }> = {
  patient_name: { label: "Patient name", color: "var(--phi-patient)" },
  date_of_birth: { label: "Date of birth", color: "var(--phi-dob)" },
  member_id: { label: "Member ID", color: "var(--phi-member)" },
  claim_number: { label: "Claim number", color: "var(--phi-claim)" },
  date_of_service: { label: "Date of service", color: "var(--phi-dos)" },
  date: { label: "Other date", color: "var(--phi-date)" },
};
export const PHI_FIELDS = ["patient_name", "date_of_birth", "member_id", "claim_number", "date_of_service"];
export const fieldColor = (f: string) => FIELDS[f]?.color ?? "var(--phi-other)";
export const fieldLabel = (f: string) => FIELDS[f]?.label ?? nice(f);

const TOKEN_RE = /\[([A-Z_]+)_[0-9a-f]{6}\]/g;

const tokenStyle = (c: string) => ({
  color: c,
  backgroundColor: `color-mix(in oklch, ${c} 12%, transparent)`,
  borderColor: `color-mix(in oklch, ${c} 40%, transparent)`,
});

/** Text with [FIELD_abc123] tokens rendered as coloured pills. */
export function Tokenized({ text }: { text?: string | null }) {
  if (!text) return null;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const i = m.index ?? 0;
    if (i > last) out.push(text.slice(last, i));
    const f = m[1].toLowerCase();
    out.push(
      <mark key={i} title={`${fieldLabel(f)} – a token; the real value stays in the encrypted vault`} className="rounded-md border px-1 font-semibold" style={tokenStyle(fieldColor(f))}>
        {m[0]}
      </mark>,
    );
    last = i + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

/** Raw text with known PHI values highlighted by field (local display only). */
export function HighlightPHI({ text, spans }: { text: string; spans: { field: string; value: string }[] }) {
  const lower = text.toLowerCase();
  const marks: { start: number; end: number; field: string }[] = [];
  for (const s of spans) {
    const v = s.value.toLowerCase();
    if (!v) continue;
    for (let i = lower.indexOf(v); i !== -1; i = lower.indexOf(v, i + v.length)) marks.push({ start: i, end: i + v.length, field: s.field });
  }
  marks.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: ReactNode[] = [];
  let pos = 0;
  for (const m of marks) {
    if (m.start < pos) continue;
    out.push(text.slice(pos, m.start));
    const c = fieldColor(m.field);
    out.push(
      <mark key={m.start} title={`PHI: ${fieldLabel(m.field)}`} className="rounded-sm border-b-2 px-0.5 font-semibold" style={{ color: c, borderColor: c, backgroundColor: `color-mix(in oklch, ${c} 14%, transparent)` }}>
        {text.slice(m.start, m.end)}
      </mark>,
    );
    pos = m.end;
  }
  out.push(text.slice(pos));
  return <>{out}</>;
}

export function Legend({ fields = Object.keys(FIELDS) }: { fields?: string[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {fields.map((f) => (
        <span key={f} className="inline-flex items-center gap-1.5">
          <i className="size-2.5 rounded-sm" style={{ background: fieldColor(f) }} />
          {fieldLabel(f)}
        </span>
      ))}
    </div>
  );
}
