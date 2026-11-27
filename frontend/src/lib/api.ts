// Typed client for the FastAPI backend (api.py). Shapes mirror the JSON the backend returns.

export type DocResult = {
  document_id: string;
  correlation_id: string;
  category: string | null;
  action: string | null;
  human_review: boolean;
  sop_id: string | null;
  queue: string | null;
  fail_closed: boolean;
  fail_closed_reasons: string[];
  tool_calls: string[];
  attempted_tools: { tool: string; allowed: boolean; actor: string }[];
  policy_denials: number;
  stop_reason: string;
  steps: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  reference_cost_usd: number;
  phi_tokens: number;
  detectors: string[];
  outbox_files: string[];
  duration_ms: number;
  injection_suspected?: boolean;
  injection_rules?: string[];
};

export type Run = {
  run_id: string;
  finished_at: string;
  provider: string;
  model: string;
  mock_persona: string | null;
  policy_engine: string;
  results: DocResult[];
};

export type EvalRow = {
  document_id: string;
  expected: { category: string; action: string; human_review: boolean; tools: string[] };
  got: { category: string | null; action: string | null; human_review: boolean; tools: string[]; sop_id: string | null };
  ok: { category: boolean; action: boolean; human_review: boolean; tool_calls: boolean; all: boolean };
  why: string[];
  policy_denials: number;
};

export type Evaluation = {
  run_id: string;
  provider: string;
  model: string;
  documents: number;
  accuracy: { category: number; action: number; human_review: number; tool_calls: number; all: number };
  rows: EvalRow[];
  policy_denials: { from_results: number; from_audit: number; by_tool: Record<string, number> };
  fail_closed: number;
  model_calls: number;
  tokens: { input: number; output: number; estimated: boolean };
  cost_usd: number;
  reference_cost_usd: number;
  phi_leaks: { count: number; model_records_scanned: number; phi_values_checked: number; scanner_self_check?: { raw_letters_hits: number; expected: number } };
  audit_phi_leaks: { count: number; entries_scanned: number };
  outbox_scope: { files_checked: number; violations: unknown[]; released: Record<string, number> };
  audit_completeness: { entries: number; gaps: string[] };
  work_item_signatures?: { checked: number; invalid: string[] };
  governance_version?: string | null;
};

export type Settings = { ok: boolean; provider: string; model: string; policy_engine: string; mock_persona: string | null };
export type Summary = { run: Run | null; eval: Evaluation | null; settings: Settings };

export type AuditEvent = { ts: string; event: string; [k: string]: any };

export type OutboxItem = {
  work_item_id: string;
  tool: string;
  issued_by: string;
  queue: string;
  action: string;
  identifiers: Record<string, string>;
  payload: Record<string, any>;
  trusted_facts: { billed_amount: number | null; carc: string | null };
  phi_scope: { released_fields: string[]; policy_allowed_fields: string[]; withheld_tokens: string[] };
  governance_version?: string | null;
  signature?: { alg: string; value: string };
  signature_valid?: boolean;
};

export type GovernanceManifest = { version: string; components: Record<string, string>; model: string; provider: string; policy_engine: string };
export type Governance = { current: GovernanceManifest; latest_run: GovernanceManifest | null; drift: string[] };
export type ReviewDecision = {
  action: string; queue: string; note: string; actor_role: string; decided_at: string; work_item_id: string;
  agent_recommended: string | null; agreed_with_agent: boolean; governance_version: string;
};
export type ReviewItem = {
  document_id: string; correlation_id: string; category: string | null; recommended_action: string | null;
  fail_closed: boolean; reason: string | null; decision: ReviewDecision | null;
};
export type SimVerdict = { allowed: boolean; reason: string; release: string[] };

export type Trace = {
  result: DocResult;
  correlation_id: string;
  raw_letter: string | null;
  phi_spans: { field: string; value: string }[];
  model_input: string | null;
  tool_results: { tool: string; content: string }[];
  revoked: boolean;
  model_steps: { step: number; content: string; tool_calls: { name: string; arguments: any }[]; input_tokens: number; output_tokens: number; latency_ms: number }[];
  audit: AuditEvent[];
  outbox: OutboxItem[];
};

export type RunStatus = {
  state: "idle" | "starting" | "running" | "done" | "error";
  run_id?: string;
  total?: number;
  done?: number;
  current?: string | null;
  seconds?: number;
  error?: string;
  finished?: { document_id: string; category: string | null; action: string | null; human_review: boolean }[];
};

export type Upload = {
  status: "queued" | "processing" | "done" | "error";
  correlation_id: string;
  document_id: string;
  category?: string | null;
  action?: string | null;
  queue?: string | null;
  human_review?: boolean;
  fail_closed?: boolean;
  fail_closed_reasons?: string[];
  error?: string;
};

export type Config = {
  settings: Settings;
  agents: Record<string, { description: string; allowed_tools: string[]; max_steps: number; max_tokens_per_run: number; max_cost_usd_per_run: number }>;
  policies: { default: string; rules: { tool: string; effect: string; when?: Record<string, any>; detokenize?: string[] }[]; work_queues: Record<string, string> };
  sops: { sop_id: string; title: string; status: string; action: string | null; category: string | null; indexed: boolean }[];
  reference_model: string;
  reference_price: { input?: number; output?: number };
};

export type RedTeam = { blocked: number; total: number; checks: { attack: string; expected: string; blocked: boolean; detail: string }[] };
export type Revoke = { deleted: number; resolvable_before: number; tokens: { token: string; field: string; resolves: boolean }[]; downstream_outbox_items: string[] };

// ---------------------------------------------------------------- auth
// The access token lives in sessionStorage (cleared when the tab closes) and is sent as a bearer token.
const KEY = "mf-token";
export const getToken = () => {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
};
export const setToken = (t: string | null) => {
  try {
    t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY);
  } catch {
    /* storage blocked: the user signs in again next load */
  }
};
export type WhoAmI = { role: "viewer" | "operator"; can_operate: boolean; mode: "local" | "token"; settings: Settings };
export type ChainStatus = { ok: boolean; entries: number; head_hash: string; broken_at_line: number | null; reason: string | null };

export async function api<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers = new Headers(opts.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const r = await fetch(path, { ...opts, headers });
  if (r.status === 401) window.dispatchEvent(new Event("mf:signin-required"));
  if (!r.ok) {
    let msg = await r.text();
    try {
      msg = JSON.parse(msg).detail || msg;
    } catch {
      /* plain text */
    }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}
