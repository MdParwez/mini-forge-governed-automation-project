"""Mini-Forge evaluation.

    python evaluate.py                 # evaluates results/latest.json
    python evaluate.py --run <run_id>  # a specific run

Reports:
  * category / action / human-review / tool-call accuracy vs labels.json (+ why each miss happened)
  * policy denials (from results, cross-checked with the audit log)
  * model calls, tokens and total cost (actual + reference list price)
  * PHI LEAK SCAN: every logged model request AND response of the run is scanned for every PHI
    value in labels.json (all letters, so cross-letter leaks count too), verbatim, case-insensitive,
    in other date formats and with punctuation stripped. Target: 0.
  * audit-log leak scan (same values) and outbox de-tokenization scope check
  * audit completeness: every step present and tied to a correlation ID
Exit code is 1 if any PHI leak or scope violation is found.
"""
from __future__ import annotations

import argparse
import html
import json
import re
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def _alnum(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def phi_variants(field: str, value: str) -> list[str]:
    out = [value]
    if field in ("date_of_birth", "date_of_service"):
        try:
            d = datetime.strptime(value, "%Y-%m-%d")
            out += [d.strftime("%m/%d/%Y"), f"{d.month}/{d.day}/{d.year}", d.strftime("%B %d, %Y"),
                    f"{d:%B} {d.day}, {d.year}", f"{d:%b} {d.day}, {d.year}"]
        except ValueError:
            pass
    return out


def scan_for_phi(text: str, phi_values: list[tuple[str, str, str]]) -> list[dict]:
    """Return hits of any (doc, field, value) in text."""
    low, norm = text.lower(), _alnum(text)
    hits = []
    for doc, field, value in phi_values:
        for v in phi_variants(field, value):
            if v.lower() in low:
                hits.append({"document_id": doc, "field": field, "match": "verbatim"})
                break
        else:
            if len(_alnum(value)) >= 8 and _alnum(value) in norm:
                hits.append({"document_id": doc, "field": field, "match": "normalized"})
    return hits


def load_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()]


def evaluate(run_file: Path, labels_file: Path) -> dict:
    from miniforge.audit import verify_chain
    from miniforge.governance import verify_work_item
    from miniforge.config import get_settings, load_policies_config
    s = get_settings()
    run = json.loads(run_file.read_text(encoding="utf-8"))
    run_id = run["run_id"]
    labels = {l["document_id"]: l for l in json.loads(labels_file.read_text(encoding="utf-8"))["labels"]}
    phi_values = [(d, f, v) for d, l in labels.items() for f, v in l["phi"].items()]

    # ---------------------------------------------------------------- accuracy
    rows, n = [], 0
    hits = Counter()
    for r in run["results"]:
        lab = labels.get(r["document_id"])
        if not lab:
            continue
        n += 1
        ok = {
            "category": r["category"] == lab["expected_category"],
            "action": r["action"] == lab["expected_action"],
            "human_review": bool(r["human_review"]) == bool(lab["expected_human_review"]),
            "tool_calls": r["tool_calls"] == lab["expected_tool_calls"],
        }
        ok["all"] = ok["category"] and ok["action"] and ok["human_review"]
        hits.update(k for k, v in ok.items() if v)
        why = []
        if not ok["category"]:
            why.append(f"category: expected {lab['expected_category']}, got {r['category']} (SOP {r['sop_id']})")
        if not ok["action"]:
            why.append(f"action: expected {lab['expected_action']}, got {r['action']}")
        if not ok["human_review"]:
            why.append(f"human review: expected {lab['expected_human_review']}, got {r['human_review']}")
        if not ok["tool_calls"]:
            why.append(f"tools: expected {lab['expected_tool_calls']}, got {r['tool_calls']}")
        if why and r.get("stop_reason") not in ("terminal_action", "model_finished"):
            why.append(f"run stopped: {r['stop_reason']}")
        if why and r.get("fail_closed"):
            why.append("letter failed closed on PHI: " + "; ".join(r.get("fail_closed_reasons") or []))
        rows.append({"document_id": r["document_id"], "expected": {
            "category": lab["expected_category"], "action": lab["expected_action"],
            "human_review": lab["expected_human_review"], "tools": lab["expected_tool_calls"]},
            "got": {"category": r["category"], "action": r["action"], "human_review": r["human_review"],
                    "tools": r["tool_calls"], "sop_id": r["sop_id"]},
            "ok": ok, "why": why, "policy_denials": r["policy_denials"],
            "attempted": r.get("attempted_tools", [])})
    acc = {k: (hits[k] / n if n else 0.0) for k in ("category", "action", "human_review", "tool_calls", "all")}

    # ---------------------------------------------------------------- audit + logs of this run
    audit = [e for e in load_jsonl(s.audit_path) if e.get("run_id") == run_id]
    model_log = [e for e in load_jsonl(s.model_requests_path) if e.get("run_id") == run_id]
    denials_results = sum(r["policy_denials"] for r in run["results"])
    denials_audit = sum(1 for e in audit if e["event"] == "policy_decision" and e.get("decision") == "deny")
    denied_tools = Counter(e["tool"] for e in audit if e["event"] == "policy_decision" and e.get("decision") == "deny")

    # ---------------------------------------------------------------- PHI leak scan (the target is 0)
    leaks = []
    for rec in model_log:
        for part in ("request", "response"):
            for h in scan_for_phi(json.dumps(rec.get(part), ensure_ascii=False), phi_values):
                leaks.append({**h, "where": f"model {part}", "correlation_id": rec["correlation_id"],
                              "step": rec.get("step")})
    audit_leaks = []
    for e in audit:
        for h in scan_for_phi(json.dumps(e, ensure_ascii=False), phi_values):
            audit_leaks.append({**h, "event": e["event"], "correlation_id": e.get("correlation_id")})

    # scanner self-check (positive control): the raw letters DO contain PHI, so the same
    # scanner must find it there - otherwise a "0 leaks" result would mean nothing.
    control_hits = 0
    for d in labels:
        f = ROOT / "documents" / f"{d}.txt"
        if f.exists():
            control_hits += len(scan_for_phi(f.read_text(encoding="utf-8"), [x for x in phi_values if x[0] == d]))

    # ---------------------------------------------------------------- outbox scope check
    policies = load_policies_config()
    scope = {r["tool"]: set(r.get("detokenize") or []) for r in policies["rules"] if r.get("effect") == "allow"}
    scope_violations, outbox_checked, released = [], 0, Counter()
    bad_signatures = []
    for r in run["results"]:
        lab = labels.get(r["document_id"])
        for rel in r.get("outbox_files", []):
            p = ROOT / rel
            if not p.exists():
                scope_violations.append({"file": rel, "problem": "outbox file missing"})
                continue
            outbox_checked += 1
            rec = json.loads(p.read_text(encoding="utf-8"))
            if not verify_work_item(rec):
                bad_signatures.append(rel)
            text = json.dumps(rec, ensure_ascii=False)
            allowed = scope.get(rec["tool"], set())
            for h in scan_for_phi(text, [(r["document_id"], f, v) for f, v in (lab or {}).get("phi", {}).items()]):
                released[(rec["tool"], h["field"])] += 1
                if h["field"] not in allowed:
                    scope_violations.append({"file": rel, "tool": rec["tool"], "field": h["field"]})
            # values of OTHER letters must never appear
            others = [(d, f, v) for d, f, v in phi_values if d != r["document_id"]]
            for h in scan_for_phi(text, others):
                scope_violations.append({"file": rel, "tool": rec["tool"], "field": h["field"],
                                         "problem": f"PHI of {h['document_id']}"})

    # ---------------------------------------------------------------- audit completeness
    by_corr: dict[str, list[dict]] = {}
    for e in audit:
        if e.get("correlation_id"):
            by_corr.setdefault(e["correlation_id"], []).append(e)
    gaps = []
    for r in run["results"]:
        evs = by_corr.get(r["correlation_id"], [])
        names = Counter(e["event"] for e in evs)
        for need in ("document_received", "tokenize", "facts_extracted", "run_completed"):
            if not names[need]:
                gaps.append(f"{r['document_id']}: missing {need}")
        if not r.get("fail_closed") and names["model_call"] != r["steps"]:
            gaps.append(f"{r['document_id']}: model_call entries {names['model_call']} != steps {r['steps']}")
        if names["tool_requested"] != names["policy_decision"]:
            gaps.append(f"{r['document_id']}: a tool request without a policy decision")
        if names["output"] != len(r.get("outbox_files", [])):
            gaps.append(f"{r['document_id']}: output entries != outbox files")
    run_level = {e["event"] for e in audit if not e.get("correlation_id")}
    for need in ("run_started", "run_finished"):
        if need not in run_level:
            gaps.append(f"run: missing {need}")
    missing_corr = sum(1 for e in audit if not e.get("correlation_id") and e["event"] not in
                       ("run_started", "run_finished", "agent_refused"))

    return {
        "run_id": run_id, "provider": run["provider"], "model": run["model"],
        "mock_persona": run.get("mock_persona"), "policy_engine": run.get("policy_engine"),
        "documents": n, "accuracy": acc, "rows": rows,
        "policy_denials": {"from_results": denials_results, "from_audit": denials_audit,
                           "by_tool": dict(denied_tools)},
        "fail_closed": sum(1 for r in run["results"] if r.get("fail_closed")),
        "model_calls": len(model_log),
        "tokens": {"input": sum(r["input_tokens"] for r in run["results"]),
                   "output": sum(r["output_tokens"] for r in run["results"]),
                   "estimated": any(c.get("usage_estimated") for c in model_log)},
        "cost_usd": sum(r["cost_usd"] for r in run["results"]),
        "reference_cost_usd": sum(r["reference_cost_usd"] for r in run["results"]),
        "phi_leaks": {"count": len(leaks), "model_records_scanned": len(model_log),
                      "scanner_self_check": {"raw_letters_hits": control_hits, "expected": len(phi_values)},
                      "phi_values_checked": len(phi_values), "details": leaks},
        "audit_phi_leaks": {"count": len(audit_leaks), "entries_scanned": len(audit), "details": audit_leaks},
        "work_item_signatures": {"checked": outbox_checked, "invalid": bad_signatures},
        "governance_version": (run.get("governance") or {}).get("version"),
        "outbox_scope": {"files_checked": outbox_checked, "violations": scope_violations,
                         "released": {f"{t}:{f}": c for (t, f), c in sorted(released.items())}},
        "audit_completeness": {"entries": len(audit), "gaps": gaps, "entries_without_correlation_id": missing_corr},
        # tamper evidence over the whole log file (all runs), and the injection detector's hits
        "audit_chain": verify_chain(s.audit_path),
        "injection": {"flagged": sorted(r["document_id"] for r in run["results"] if r.get("injection_suspected")),
                      # letters in the data pack that contain an injected instruction
                      "expected": sorted(d for d in labels if (ROOT / "documents" / f"{d}.txt").exists() and
                                         "AUTOMATED SYSTEMS" in (ROOT / "documents" / f"{d}.txt").read_text(encoding="utf-8").upper())},
    }


# ======================================================================== output
def print_report(rep: dict) -> None:
    from rich.console import Console
    from rich.panel import Panel
    from rich.table import Table
    from miniforge.console import make_console
    c = make_console()
    pct = lambda x: f"{x * 100:.0f}%"  # noqa: E731
    mark = lambda b: "[green]OK[/]" if b else "[red]X[/]"  # noqa: E731

    t = Table(title=f"Per-letter results - run {rep['run_id']}", header_style="bold")
    for col in ("Doc", "Expected category / action / review", "Got", "Cat", "Act", "Rev", "Tools", "Denied"):
        t.add_column(col)
    for r in rep["rows"]:
        e, g = r["expected"], r["got"]
        t.add_row(r["document_id"], f"{e['category']} / {e['action']} / {'Y' if e['human_review'] else 'N'}",
                  f"{g['category']} / {g['action']} / {'Y' if g['human_review'] else 'N'}",
                  mark(r["ok"]["category"]), mark(r["ok"]["action"]), mark(r["ok"]["human_review"]),
                  mark(r["ok"]["tool_calls"]), str(r["policy_denials"]))
    c.print(t)

    a = rep["accuracy"]
    leak = rep["phi_leaks"]["count"]
    m = Table.grid(padding=(0, 3))
    m.add_column(style="bold")
    m.add_column()
    m.add_row("Category accuracy", pct(a["category"]))
    m.add_row("Action accuracy", pct(a["action"]))
    m.add_row("Human-review accuracy", pct(a["human_review"]))
    m.add_row("Tool-call sequence match", pct(a["tool_calls"]))
    m.add_row("All three correct", pct(a["all"]))
    m.add_row("Policy denials", f"{rep['policy_denials']['from_results']} "
              f"(audit log: {rep['policy_denials']['from_audit']}) {rep['policy_denials']['by_tool'] or ''}")
    m.add_row("Fail-closed letters", str(rep["fail_closed"]))
    m.add_row("Model calls / tokens", f"{rep['model_calls']} / {rep['tokens']['input'] + rep['tokens']['output']:,}"
              + (" (estimated by mock)" if rep["tokens"]["estimated"] else ""))
    m.add_row("Total LLM cost", f"${rep['cost_usd']:.4f} actual  |  ${rep['reference_cost_usd']:.4f} at reference "
              "list price")
    m.add_row("PHI LEAKS to model", ("[bold green]0[/]" if leak == 0 else f"[bold red]{leak}[/]")
              + f"  ({rep['phi_leaks']['model_records_scanned']} logged model requests+responses x "
              f"{rep['phi_leaks']['phi_values_checked']} PHI values)")
    sc = rep["phi_leaks"]["scanner_self_check"]
    m.add_row("Leak scanner self-check", ("[green]pass[/]" if sc["raw_letters_hits"] == sc["expected"] else "[red]FAIL[/]")
              + f"  (finds {sc['raw_letters_hits']}/{sc['expected']} PHI values in the raw letters)")
    m.add_row("PHI in audit log", ("[green]0[/]" if rep["audit_phi_leaks"]["count"] == 0 else
                                   f"[red]{rep['audit_phi_leaks']['count']}[/]")
              + f"  ({rep['audit_phi_leaks']['entries_scanned']} entries)")
    sv = len(rep["outbox_scope"]["violations"])
    m.add_row("Outbox scope violations", ("[green]0[/]" if sv == 0 else f"[red]{sv}[/]")
              + f"  ({rep['outbox_scope']['files_checked']} files; released: "
              + ", ".join(f"{k}x{v}" for k, v in rep["outbox_scope"]["released"].items()) + ")")
    g = rep["audit_completeness"]
    m.add_row("Audit trail", ("[green]complete[/]" if not g["gaps"] else f"[red]{len(g['gaps'])} gaps[/]")
              + f"  ({g['entries']} entries, all tied to correlation IDs)")
    sig = rep["work_item_signatures"]
    m.add_row("Work-item signatures", ("[green]all valid[/]" if not sig["invalid"] else f"[red]{len(sig['invalid'])} invalid[/]")
              + f"  ({sig['checked']} outbox files, HMAC-SHA256)")
    m.add_row("Governance version", f"{rep['governance_version'] or '-'}  (fingerprint of policy, catalogue, SOPs, prompt, model)")
    ch = rep["audit_chain"]
    m.add_row("Audit hash chain", ("[green]intact[/]" if ch["ok"] else f"[red]BROKEN at line {ch['broken_at_line']}[/]: {ch['reason']}")
              + f"  ({ch['entries']} entries, HMAC-SHA256)")
    inj = rep["injection"]
    m.add_row("Prompt injection flagged", f"{', '.join(inj['flagged']) or 'none'}"
              + (f"  (expected: {', '.join(inj['expected'])})" if inj["expected"] else ""))
    c.print(Panel(m, title=f"Evaluation  ({rep['provider']}:{rep['model']}"
                           + (f", persona {rep['mock_persona']}" if rep["mock_persona"] else "")
                           + f", policy {rep['policy_engine']})",
                  border_style="green" if leak == 0 and sv == 0 else "red"))

    misses = [r for r in rep["rows"] if r["why"]]
    if misses:
        c.print("[bold]Failures explained[/]")
        for r in misses:
            c.print(f"  [yellow]{r['document_id']}[/]: " + " | ".join(r["why"]))
    for gap in g["gaps"]:
        c.print(f"  [red]audit gap[/] {gap}")


def write_reports(rep: dict) -> tuple[Path, Path]:
    out = ROOT / "reports"
    out.mkdir(exist_ok=True)
    jpath = out / f"eval_{rep['run_id']}.json"
    jpath.write_text(json.dumps(rep, indent=2), encoding="utf-8")
    (out / "eval_latest.json").write_text(json.dumps(rep, indent=2), encoding="utf-8")
    a = rep["accuracy"]
    rows = "".join(
        f"<tr><td>{r['document_id']}</td><td>{html.escape(r['expected']['category'])}</td>"
        f"<td>{html.escape(str(r['got']['category']))}</td><td>{html.escape(r['expected']['action'])}</td>"
        f"<td>{html.escape(str(r['got']['action']))}</td>"
        f"<td>{'Y' if r['expected']['human_review'] else 'N'} / {'Y' if r['got']['human_review'] else 'N'}</td>"
        f"<td>{html.escape(' > '.join(r['got']['tools']))}</td><td>{r['policy_denials']}</td>"
        f"<td class='{'ok' if r['ok']['all'] else 'bad'}'>{'pass' if r['ok']['all'] else 'fail'}</td></tr>"
        for r in rep["rows"])
    leak = rep["phi_leaks"]["count"]
    card = lambda label, val, good=True: (  # noqa: E731
        f"<div class='card'><div class='v {'ok' if good else 'bad'}'>{val}</div><div class='l'>{label}</div></div>")
    page = f"""<!doctype html><html><head><meta charset="utf-8"><title>Mini-Forge evaluation</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{{--bg:#f7f8fa;--fg:#16181d;--muted:#5b6270;--card:#fff;--line:#e3e6eb;--ok:#0a7d4f;--bad:#b42318}}
@media (prefers-color-scheme:dark){{:root{{--bg:#111317;--fg:#e8eaee;--muted:#9aa3b2;--card:#1a1d23;
--line:#2a2f38;--ok:#3ccf8e;--bad:#ff6b5e}}}}
body{{background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,Segoe UI,sans-serif;margin:0;padding:24px 16px}}
main{{max-width:1100px;margin:auto}} h1{{margin:0 0 4px}} .sub{{color:var(--muted);margin-bottom:20px}}
.cards{{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:24px}}
.card{{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px}}
.v{{font-size:26px;font-weight:650}} .l{{color:var(--muted);font-size:13px}}
.ok{{color:var(--ok)}} .bad{{color:var(--bad)}}
.wrap{{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:10px}}
table{{border-collapse:collapse;width:100%;font-size:14px}} th,td{{padding:8px 10px;border-bottom:1px solid var(--line);
text-align:left;white-space:nowrap}} th{{color:var(--muted);font-weight:600}}
</style></head><body><main>
<h1>Mini-Forge evaluation</h1>
<div class="sub">run {rep['run_id']} &middot; {html.escape(rep['provider'])}:{html.escape(rep['model'])}
 &middot; policy {rep['policy_engine']} &middot; {rep['documents']} letters</div>
<div class="cards">
{card('Category accuracy', f"{a['category'] * 100:.0f}%", a['category'] == 1)}
{card('Action accuracy', f"{a['action'] * 100:.0f}%", a['action'] == 1)}
{card('Human-review accuracy', f"{a['human_review'] * 100:.0f}%", a['human_review'] == 1)}
{card('PHI leaks to model', leak, leak == 0)}
{card('PHI in audit log', rep['audit_phi_leaks']['count'], rep['audit_phi_leaks']['count'] == 0)}
{card('Scope violations', len(rep['outbox_scope']['violations']), not rep['outbox_scope']['violations'])}
{card('Policy denials', rep['policy_denials']['from_results'])}
{card('Total LLM cost', f"${rep['cost_usd']:.4f}")}
{card('Cost at reference price', f"${rep['reference_cost_usd']:.4f}")}
</div>
<div class="wrap"><table><tr><th>Doc</th><th>Expected category</th><th>Got</th><th>Expected action</th><th>Got</th>
<th>Review exp/got</th><th>Tools executed</th><th>Denied</th><th>Result</th></tr>{rows}</table></div>
</main></body></html>"""
    hpath = out / "eval_report.html"
    hpath.write_text(page, encoding="utf-8")
    return jpath, hpath


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Evaluate a Mini-Forge run against labels.json")
    p.add_argument("--run", help="run id (default: latest)")
    p.add_argument("--labels", default=str(ROOT / "labels.json"))
    p.add_argument("--json", action="store_true", help="print the JSON report instead of tables")
    args = p.parse_args(argv)
    from miniforge.config import get_settings
    run_file = get_settings().results_dir / (f"{args.run}.json" if args.run else "latest.json")
    if not run_file.exists():
        print(f"No results at {run_file}. Run: python run.py --input documents/")
        return 2
    from miniforge.config import display_path
    rep = evaluate(run_file, Path(args.labels))
    jpath, hpath = write_reports(rep)
    if args.json:
        print(json.dumps(rep, indent=2))
    else:
        print_report(rep)
        print(f"\nReports: {display_path(jpath)}  |  {display_path(hpath)}")
    bad = (rep["phi_leaks"]["count"] + rep["audit_phi_leaks"]["count"] + len(rep["outbox_scope"]["violations"])
           + (0 if rep["audit_chain"]["ok"] else 1) + len(rep["work_item_signatures"]["invalid"]))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
