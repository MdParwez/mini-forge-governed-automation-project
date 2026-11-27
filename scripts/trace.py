"""Show one letter's full journey through the last run, from the audit log.

    python scripts/trace.py DOC-012

1. what the model actually received (tokenized),
2. every audited step in order (tokenize, model calls, policy decisions, tools, outputs),
3. the outbox work items it produced (with exactly the fields that were released).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

# scripts/ live one level below the project root; make `import miniforge` work from anywhere
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

ROOT = Path(__file__).resolve().parent.parent


def main(argv=None) -> int:
    argv = argv if argv is not None else sys.argv[1:]
    if not argv:
        print(__doc__)
        return 2
    doc = argv[0]
    from rich.panel import Panel
    from rich.syntax import Syntax
    from rich.table import Table

    from miniforge.config import get_settings
    from miniforge.console import make_console

    c = make_console()
    s = get_settings()
    latest = s.results_dir / "latest.json"
    if not latest.exists():
        c.print("No run yet. Run: python run.py --input documents/")
        return 2
    run = json.loads(latest.read_text(encoding="utf-8"))
    res = next((r for r in run["results"] if r["document_id"] == doc), None)
    if not res:
        c.print(f"{doc} is not in the latest run")
        return 2
    corr = res["correlation_id"]

    reqs = [json.loads(x) for x in s.model_requests_path.read_text(encoding="utf-8").splitlines()
            if x.strip() and f'"{corr}"' in x] if s.model_requests_path.exists() else []
    if reqs:
        user = next(m["content"] for m in reqs[0]["request"]["messages"] if m["role"] == "user")
        c.print(Panel(user, title=f"What the model saw for {doc}  (correlation {corr})", border_style="cyan"))
    else:
        c.print(Panel("The model was never called for this letter (fail closed).", border_style="red"))

    t = Table(title="Audit trail", header_style="bold")
    for col in ("Time", "Event", "Detail"):
        t.add_column(col, overflow="fold")
    for line in s.audit_path.read_text(encoding="utf-8").splitlines():
        e = json.loads(line)
        if e.get("correlation_id") != corr:
            continue
        ev = e["event"]
        if ev == "tokenize":
            d = f"{e['token_count']} tokens {e['fields']}  residual check: {e['residual_check']}"
        elif ev == "model_call":
            d = (f"step {e['step']} {e['model']}  in {e['input_tokens']} / out {e['output_tokens']} tokens  "
                 f"${e['cost_usd']:.5f} (ref ${e['reference_cost_usd']:.5f})  -> {e['tool_calls']}")
        elif ev == "policy_decision":
            colour = "green" if e["decision"] == "allow" else "red"
            d = f"[{colour}]{e['decision'].upper()}[/] {e['tool']}: {e['reason']}  release={e['detokenize_fields']}"
        elif ev == "tool_requested":
            d = f"{e['actor']} -> {e['tool']} {json.dumps(e.get('arguments'))[:160]}"
        elif ev == "detokenize":
            d = f"released {e['released_fields']} (allowed {e['allowed_fields']}), withheld {e['withheld_token_count']}"
        elif ev == "output":
            d = f"{e['outbox_file']} -> {e['queue']}"
        elif ev == "run_completed":
            d = f"{e['category']} / {e['action']} / review={e['human_review']}  ({e['stop_reason']})"
        else:
            d = json.dumps({k: v for k, v in e.items() if k not in ("ts", "event", "correlation_id", "run_id",
                                                                   "document_id")})[:200]
        t.add_row(e["ts"][11:23], ev, d)
    c.print(t)

    for rel in res["outbox_files"]:
        p = Path(rel) if Path(rel).is_absolute() else ROOT / rel
        if p.exists():
            c.print(Panel(Syntax(p.read_text(encoding="utf-8"), "json", word_wrap=True),
                          title=f"outbox: {p.name}", border_style="green"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
