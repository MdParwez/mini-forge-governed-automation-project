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

import hashlib
import hmac
import json
import os
import secrets
import threading
import time
import uuid
from contextlib import contextmanager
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
    entry = json.loads(json.dumps(entry, ensure_ascii=False, default=str))  # exactly what verify will re-read
    path = get_settings().audit_path
    with _lock, _file_lock(path):
        seq, prev = _tail(path)
        entry["seq"] = seq + 1
        entry["prev_hash"] = prev
        entry["hash"] = _entry_hash(entry, prev)
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entry


# ---------------------------------------------------------------- tamper evidence
# Every line carries seq, prev_hash and hash = HMAC-SHA256(key, prev_hash + canonical(entry)).
# Editing, deleting, inserting or reordering any line breaks the chain from that point on, and
# without the key the chain cannot be recomputed to hide it. (Production: key in a KMS/HSM and the
# head hash periodically anchored somewhere write-once.)
GENESIS = "0" * 64


def _audit_key() -> bytes:
    env = os.environ.get("AUDIT_HMAC_KEY", "").strip()
    if env:
        return env.encode()
    key_file = get_settings().data_dir / "audit.key"
    if not key_file.exists():
        key_file.write_text(secrets.token_hex(32), encoding="utf-8")
    return key_file.read_text(encoding="utf-8").strip().encode()


def _canonical(entry: dict) -> bytes:
    body = {k: v for k, v in entry.items() if k != "hash"}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _entry_hash(entry: dict, prev: str) -> str:
    return hmac.new(_audit_key(), prev.encode() + _canonical(entry), hashlib.sha256).hexdigest()


def _tail(path) -> tuple[int, str]:
    """(seq, hash) of the last chained line, or (0, GENESIS)."""
    if not path.exists() or path.stat().st_size == 0:
        return 0, GENESIS
    with open(path, "rb") as fh:
        fh.seek(0, os.SEEK_END)
        pos = fh.tell()
        chunk = b""
        while pos > 0 and chunk.count(b"\n") < 2:
            step = min(4096, pos)
            pos -= step
            fh.seek(pos)
            chunk = fh.read(step) + chunk
    for line in reversed(chunk.splitlines()):
        if line.strip():
            last = json.loads(line)
            return int(last.get("seq", 0)), last.get("hash", GENESIS)
    return 0, GENESIS


@contextmanager
def _file_lock(path):
    """Cross-process lock, so the API server and a CLI run can append to the same log safely."""
    lock_path = str(path) + ".lock"
    fh = open(lock_path, "a+b")
    try:
        if os.name == "nt":
            import msvcrt
            fh.seek(0)
            for _ in range(200):
                try:
                    msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    time.sleep(0.01)
        else:
            import fcntl
            fcntl.flock(fh, fcntl.LOCK_EX)
        yield
    finally:
        try:
            if os.name == "nt":
                import msvcrt
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(fh, fcntl.LOCK_UN)
        except OSError:
            pass
        fh.close()


def verify_chain(path=None) -> dict:
    """Re-compute every link. Returns ok, number of entries and the first broken line (1-based)."""
    path = path or get_settings().audit_path
    result = {"ok": True, "entries": 0, "head_hash": GENESIS, "broken_at_line": None, "reason": None}
    if not path.exists():
        return result
    prev, expected_seq = GENESIS, 1
    with open(path, encoding="utf-8") as fh:
        for n, line in enumerate(fh, start=1):
            if not line.strip():
                continue
            try:
                e = json.loads(line)
            except json.JSONDecodeError:
                return {**result, "ok": False, "broken_at_line": n, "reason": "line is not valid JSON"}
            if "hash" not in e:
                return {**result, "ok": False, "broken_at_line": n, "reason": "entry has no hash (unchained)"}
            if e.get("seq") != expected_seq:
                return {**result, "ok": False, "broken_at_line": n, "reason": f"sequence gap: expected {expected_seq}, found {e.get('seq')} (line deleted, inserted or reordered)"}
            if e.get("prev_hash") != prev:
                return {**result, "ok": False, "broken_at_line": n, "reason": "prev_hash does not match the previous entry (line deleted, inserted or reordered)"}
            if not hmac.compare_digest(_entry_hash(e, prev), e["hash"]):
                return {**result, "ok": False, "broken_at_line": n, "reason": "content was modified after it was written (HMAC mismatch)"}
            prev, expected_seq = e["hash"], expected_seq + 1
            result["entries"] += 1
    result["head_hash"] = prev
    return result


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
