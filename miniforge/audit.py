"""Append-only JSON-lines audit log.

One line per step (tokenize, model_call, policy_decision, tool_call, detokenize,
output, ...). Every line carries the correlation ID of the letter it belongs to.

Raw PHI must never land here. Callers only pass tokens, counts and field names,
and as a second line of defence every entry is checked against the PHI values
that are registered for its correlation ID before it is written. Anything that
matches is replaced with "[REDACTED]" and the entry is marked phi_redacted=true,
which the evaluation script reports.
"""
from __future__ import annotations

import json
import threading
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable

from .config import get_settings

_lock = threading.Lock()
# correlation_id -> raw PHI values (kept in memory only, never written)
_guards: dict[str, set[str]] = {}


def new_id(prefix: str) -> str:
    return f"{prefix}-{datetime.now(timezone.utc):%Y%m%dT%H%M%S}-{uuid.uuid4().hex[:6]}"


def register_phi_guard(correlation_id: str, values: Iterable[str]) -> None:
    """Tell the audit log which raw values must never be written for this letter."""
    _guards.setdefault(correlation_id, set()).update(v for v in values if v and len(v) >= 3)


def clear_phi_guard(correlation_id: str) -> None:
    _guards.pop(correlation_id, None)


def _scrub(obj: Any, values: set[str]) -> tuple[Any, bool]:
    if isinstance(obj, str):
        hit = False
        out = obj
        for v in values:
            if v.lower() in out.lower():
                hit = True
                # case-insensitive replace
                idx = out.lower().find(v.lower())
                while idx != -1:
                    out = out[:idx] + "[REDACTED]" + out[idx + len(v):]
                    idx = out.lower().find(v.lower())
        return out, hit
    if isinstance(obj, dict):
        hit_any = False
        res = {}
        for k, v in obj.items():
            res[k], h = _scrub(v, values)
            hit_any = hit_any or h
        return res, hit_any
    if isinstance(obj, (list, tuple)):
        hit_any = False
        res_list = []
        for v in obj:
            r, h = _scrub(v, values)
            res_list.append(r)
            hit_any = hit_any or h
        return res_list, hit_any
    return obj, False


def audit(event: str, correlation_id: str | None, run_id: str | None = None,
          document_id: str | None = None, **details: Any) -> dict:
    entry = {
        "ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
        "event": event,
        "correlation_id": correlation_id,
        "run_id": run_id,
        "document_id": document_id,
        **details,
    }
    guard = _guards.get(correlation_id or "", set())
    if guard:
        entry, hit = _scrub(entry, guard)
        if hit:
            entry["phi_redacted"] = True
    line = json.dumps(entry, ensure_ascii=False, default=str)
    path = get_settings().audit_path
    with _lock:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    return entry


def read_audit(run_id: str | None = None) -> list[dict]:
    path = get_settings().audit_path
    if not path.exists():
        return []
    out = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            e = json.loads(line)
            if run_id is None or e.get("run_id") == run_id:
                out.append(e)
    return out
