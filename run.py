"""Mini-Forge batch runner.

    python run.py --input documents/                 # process every letter, unattended
    python run.py --input documents/ --fresh         # wipe previous outbox/logs/vault first
    python run.py --input documents/ --engine cedar  # Cedar policy engine instead of YAML
    python run.py --input documents/ --persona naive # mock model that obeys injected instructions
    python run.py --input documents/ --agent rogue   # refused: not in the catalogue
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Mini-Forge: PHI-safe denial triage batch runner")
    p.add_argument("--input", default="documents/", help="folder of .txt letters (or a single file)")
    p.add_argument("--agent", default="denial_triage", help="agent name from config/agents.yaml")
    p.add_argument("--engine", choices=["yaml", "cedar"], help="policy engine (default: POLICY_ENGINE or yaml)")
    p.add_argument("--persona", choices=["careful", "naive"], help="mock model persona")
    p.add_argument("--fresh", action="store_true", help="delete outbox/, logs/, results/ and the vault first")
    p.add_argument("--quiet", action="store_true", help="minimal output")
    return p.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    if args.engine:
        os.environ["POLICY_ENGINE"] = args.engine
    if args.persona:
        os.environ["MOCK_PERSONA"] = args.persona
    if args.fresh:
        for d in ("outbox", "logs", "results"):
            shutil.rmtree(ROOT / d, ignore_errors=True)
        # wipe the vault and uploads, but keep keys and API tokens (data/*.key, data/api_tokens.json)
        for f in ("vault.sqlite", "inbox"):
            target = ROOT / "data" / f
            shutil.rmtree(target, ignore_errors=True) if target.is_dir() else target.unlink(missing_ok=True)

    from rich.console import Console
    from rich.panel import Panel
    from rich.table import Table

    from miniforge.audit import audit, new_id
    from miniforge.catalogue import AgentNotInCatalogue
    from miniforge.config import display_path, get_settings
    from miniforge.pipeline import Runner

    from miniforge.console import make_console
    console = make_console()
    s = get_settings()
    src = Path(args.input)
    files = sorted(src.glob("*.txt")) if src.is_dir() else [src]
    if not files:
        console.print(f"[red]No .txt letters found in {src}[/]")
        return 1

    try:
        runner = Runner(agent_name=args.agent)
    except AgentNotInCatalogue as e:
        run_id = new_id("run")
        audit("agent_refused", None, run_id, None, agent=args.agent, reason=str(e))
        console.print(Panel(f"[bold red]REFUSED[/]\n{e}\n\nNothing was processed. "
                            f"This refusal was written to {display_path(s.audit_path)}.",
                            title="Agent catalogue", border_style="red"))
        return 2

    audit("run_started", None, runner.run_id, None, agent=runner.agent.name, provider=s.llm_provider,
          model=s.llm_model, policy_engine=runner.policy.name, documents=len(files),
          limits={"max_steps": runner.agent.max_steps, "max_tokens_per_run": runner.agent.max_tokens_per_run,
                  "max_cost_usd_per_run": runner.agent.max_cost_usd_per_run},
          governance=runner.governance)

    mode = s.llm_provider + (f" ({s.mock_persona} persona - offline, no API key)" if s.llm_provider == "mock" else "")
    console.print(Panel.fit(
        f"[bold]Mini-Forge[/] - PHI-safe denial triage\n"
        f"run [cyan]{runner.run_id}[/]   agent [cyan]{runner.agent.name}[/] (from catalogue)\n"
        f"model [cyan]{s.llm_model}[/] via [cyan]{mode}[/]\n"
        f"policy engine [cyan]{runner.policy.name}[/] (deny by default)   "
        f"SOPs indexed [cyan]{len(runner.sops.indexed)}[/], excluded (not approved) "
        f"[yellow]{', '.join(x.sop_id for x in runner.sops.excluded) or 'none'}[/]\n"
        f"limits per letter: {runner.agent.max_steps} steps, {runner.agent.max_tokens_per_run:,} tokens, "
        f"${runner.agent.max_cost_usd_per_run}",
        border_style="cyan"))

    table = Table(title=f"{len(files)} letters", header_style="bold", show_lines=False)
    for col in ("Doc", "PHI tok", "Category", "Action", "Queue", "Review", "Tools executed", "Denied", "Steps",
                "Tokens"):
        table.add_column(col, no_wrap=col in ("Doc", "Tokens"))

    results = []
    t0 = time.perf_counter()
    with console.status("[cyan]processing...", spinner="line") as status:
        for f in files:
            status.update(f"[cyan]processing {f.name} ...")
            r = runner.process(f)
            results.append(r)
            if r.fail_closed:
                phi = "[red]FAIL-CLOSED[/]"
            else:
                phi = f"[green]{r.phi_tokens}[/]"
            table.add_row(
                r.document_id, phi, r.category or "-", r.action or "-", r.queue or "-",
                "[yellow]YES[/]" if r.human_review else "no",
                " > ".join(x.replace("_for_human_review", "").replace("_to_work_queue", "") for x in r.tool_calls)
                or "-",
                f"[red]{r.policy_denials}[/]" if r.policy_denials else "0",
                str(r.steps), f"{r.input_tokens + r.output_tokens:,}")
    elapsed = time.perf_counter() - t0
    if not args.quiet:
        console.print(table)

    path = runner.write_results(results, str(src))
    tokens = sum(r.input_tokens + r.output_tokens for r in results)
    cost = sum(r.cost_usd for r in results)
    ref = sum(r.reference_cost_usd for r in results)
    audit("run_finished", None, runner.run_id, None, documents=len(results), tokens=tokens,
          cost_usd=round(cost, 8), reference_cost_usd=round(ref, 8),
          policy_denials=sum(r.policy_denials for r in results), seconds=round(elapsed, 2))
    console.print(Panel.fit(
        f"[green]Done[/] - {len(results)} letters in {elapsed:.1f}s   "
        f"human review: {sum(r.human_review for r in results)}   "
        f"policy denials: {sum(r.policy_denials for r in results)}   "
        f"fail-closed: {sum(r.fail_closed for r in results)}\n"
        f"model calls: {sum(r.steps for r in results)}   tokens: {tokens:,}   "
        f"cost: [bold]${cost:.4f}[/] actual, ${ref:.4f} at {runner.gateway.reference_model} list price\n"
        f"outbox: {len(list(s.outbox_dir.glob('*.json')))} files   results: {display_path(path)}   "
        f"audit: {display_path(s.audit_path)}\n\n"
        f"Next: [bold]python evaluate.py[/]",
        border_style="green"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
