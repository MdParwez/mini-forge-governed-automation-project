"""Governance: which rules made a decision, and proof an output wasn't altered.

* manifest() fingerprints everything that governs a decision - the agent catalogue, the action policy
  (YAML and Cedar), every SOP file, the model settings and the agent's system prompt - into one short
  "governance version". It is stamped on every run, audit run_started entry and work item, so for any
  decision you can say exactly which rules were in force, and spot config drift between runs.
* sign_work_item() / verify_work_item() put an HMAC-SHA256 signature on each outbox JSON, so a
  downstream system can check a work item came from the platform and was not edited afterwards.
  The key is OUTBOX_SIGNING_KEY, or a generated data/outbox.key (production: a KMS key).
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets

from .config import get_settings


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def manifest() -> dict:
    from .agent import SYSTEM_PROMPT  # local import: agent imports tools, tools imports this module

    s = get_settings()
    files = [s.config_dir / "agents.yaml", s.config_dir / "policies.yaml", s.root / "policies" / "denial_triage.cedar",
             *sorted(s.sops_dir.glob("*.md"))]
    parts = {f.relative_to(s.root).as_posix(): _sha(f.read_bytes()) for f in files if f.exists()}
    parts["agent system prompt"] = _sha(SYSTEM_PROMPT.encode("utf-8"))
    parts["model settings"] = _sha(f"{s.llm_provider}|{s.llm_model}|{s.policy_engine}".encode("utf-8"))
    version = _sha(json.dumps(parts, sort_keys=True).encode("utf-8"))[:12]
    return {"version": version, "components": {k: v[:16] for k, v in parts.items()},
            "model": s.llm_model, "provider": s.llm_provider, "policy_engine": s.policy_engine}


def diff(old: dict | None, new: dict) -> list[str]:
    """Names of governed components that changed between two manifests."""
    if not old:
        return []
    a, b = old.get("components", {}), new.get("components", {})
    return sorted(k for k in set(a) | set(b) if a.get(k) != b.get(k))


# ---------------------------------------------------------------- work-item signatures
def _key() -> bytes:
    env = os.environ.get("OUTBOX_SIGNING_KEY", "").strip()
    if env:
        return env.encode()
    path = get_settings().data_dir / "outbox.key"
    if not path.exists():
        path.write_text(secrets.token_hex(32), encoding="utf-8")
    return path.read_text(encoding="utf-8").strip().encode()


def _canonical(record: dict) -> bytes:
    body = {k: v for k, v in record.items() if k != "signature"}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def sign_work_item(record: dict) -> dict:
    record["signature"] = {"alg": "HMAC-SHA256", "value": hmac.new(_key(), _canonical(record), hashlib.sha256).hexdigest()}
    return record


def verify_work_item(record: dict) -> bool:
    sig = (record.get("signature") or {}).get("value", "")
    expected = hmac.new(_key(), _canonical(record), hashlib.sha256).hexdigest()
    return bool(sig) and hmac.compare_digest(sig, expected)
