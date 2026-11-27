"""Consent revocation: destroy one letter's vault entries and prove its tokens no longer resolve.

    python scripts/revoke.py --document DOC-004          # every correlation (run) of that letter
    python scripts/revoke.py --correlation-id corr-...   # one specific processing of a letter
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

# scripts/ live one level below the project root; make `import miniforge` work from anywhere
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Revoke consent: delete a letter's PHI from the vault")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--document", help="document id, e.g. DOC-004")
    g.add_argument("--correlation-id")
    p.add_argument("--reason", default="patient revoked consent")
    args = p.parse_args(argv)

    from rich.console import Console
    from rich.table import Table

    from miniforge.audit import audit, new_id
    from miniforge.config import get_settings
    from miniforge.vault import Vault

    from miniforge.console import make_console
    c = make_console()
    vault = Vault()
    corrs = [args.correlation_id] if args.correlation_id else vault.correlations_for_document(args.document)
    if not corrs:
        c.print(f"[yellow]No vault entries found for {args.document or args.correlation_id}.[/]")
        return 1
    request_id = new_id("revoke")
    s = get_settings()
    for corr in corrs:
        tokens = vault.tokens(corr)
        before = {t: vault.resolve(t, corr) is not None for t, _ in tokens}
        deleted = vault.revoke(corr)
        after = {t: vault.resolve(t, corr) is not None for t, _ in tokens}
        # downstream copies: outbox items already released for this letter
        released = sorted(x.name for x in s.outbox_dir.glob(f"*__{corr}-*.json"))
        audit("consent_revoked", corr, None, args.document, request_id=request_id, reason=args.reason,
              vault_rows_deleted=deleted, tokens=[t for t, _ in tokens],
              tokens_resolvable_after=sum(after.values()), downstream_outbox_items=released)

        t = Table(title=f"Consent revoked - {corr}", header_style="bold")
        t.add_column("Token")
        t.add_column("Field")
        t.add_column("Before")
        t.add_column("After")
        for tok, fld in tokens:
            t.add_row(tok, fld, "[green]resolves[/]" if before[tok] else "-",
                      "[red]UNRESOLVABLE[/]" if not after[tok] else "[yellow]still resolves[/]")
        c.print(t)
        c.print(f"  vault rows deleted: [bold]{deleted}[/]   tokens still resolvable: [bold]{sum(after.values())}[/]")
        if released:
            c.print(f"  [yellow]note[/]: {len(released)} outbox item(s) were already released downstream before "
                    f"revocation and must be purged by the receiving systems: {', '.join(released)}")
    c.print(f"\nAudit entry 'consent_revoked' written ({request_id}).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
