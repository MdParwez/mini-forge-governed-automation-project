"""Rich console that works in every Windows terminal, including redirected output."""
from __future__ import annotations

import sys

from rich.console import Console


def make_console(min_width: int = 150) -> Console:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # cp1252 consoles choke on symbols
        except (AttributeError, ValueError):
            pass
    probe = Console()
    return Console(width=max(probe.width, min_width) if not probe.is_terminal else None)
