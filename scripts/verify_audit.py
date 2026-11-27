"""Verify the tamper-evident audit log.

    python scripts/verify_audit.py              # check logs/audit.jsonl
    python scripts/verify_audit.py --demo       # copy the log, edit one entry in the copy, show it is detected

Every audit line carries seq, prev_hash and an HMAC-SHA256 over (prev_hash + the entry). Changing,
deleting, inserting or reordering any line breaks the chain at that point.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
from pathlib import Path

# scripts/ live one level below the project root; make `import miniforge` work from anywhere
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Verify the hash-chained audit log")
    p.add_argument("--path", help="audit file (default: logs/audit.jsonl)")
    p.add_argument("--demo", action="store_true", help="tamper with a copy and show the break is detected")
    args = p.parse_args(argv)

    from miniforge.audit import verify_chain
    from miniforge.config import get_settings
    from miniforge.console import make_console

    c = make_console()
    path = Path(args.path) if args.path else get_settings().audit_path
    res = verify_chain(path)
    if res["ok"]:
        c.print(f"[green]Audit chain intact[/] - {res['entries']} entries, head hash [cyan]{res['head_hash'][:16]}…[/]  ({path})")
    else:
        c.print(f"[red]Audit chain BROKEN[/] at line {res['broken_at_line']}: {res['reason']}  ({path})")

    if args.demo and res["ok"] and res["entries"] > 2:
        tmp = Path(tempfile.mkdtemp(prefix="miniforge-audit-demo-")) / "audit.jsonl"
        shutil.copy(path, tmp)
        lines = tmp.read_text(encoding="utf-8").splitlines()
        i = len(lines) // 2
        e = json.loads(lines[i])
        before = e.get("event")
        e["event"] = "nothing_happened"            # an attacker rewrites history...
        lines[i] = json.dumps(e, ensure_ascii=False)
        tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
        r = verify_chain(tmp)
        c.print(f"\nDemo: in a copy, line {i + 1} '{before}' was changed to 'nothing_happened'.")
        c.print(f"  -> {'[red]detected[/]' if not r['ok'] else '[yellow]NOT detected[/]'} at line {r['broken_at_line']}: {r['reason']}")
        del lines[i]                               # ...or deletes a line
        tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
        r = verify_chain(tmp)
        c.print(f"Demo: line {i + 1} deleted from the copy -> {'[red]detected[/]' if not r['ok'] else '[yellow]NOT detected[/]'}: {r['reason']}")
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
