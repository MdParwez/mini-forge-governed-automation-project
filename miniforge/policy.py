"""Deny-by-default action policy, enforced in code before every tool call.

Two interchangeable engines (POLICY_ENGINE=yaml|cedar):

* YamlPolicyEngine  - reads config/policies.yaml directly.
* CedarPolicyEngine - evaluates policies/denial_triage.cedar with the cedarpy library
                      (Cedar is AWS's open-source policy language; default deny is built in).

Both engines answer the same question:
    may agent A call tool T with context C (category, billed_amount, ...)?
and both return which fields that tool may de-tokenize (always from policies.yaml,
because Cedar decides *whether*, the field scope is data). A parity test proves the
two engines agree.

The context used for conditions comes from trusted, deterministic extraction of the
letter (e.g. billed_amount is parsed by code), never from what the model claims.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from .config import get_settings, load_policies_config


@dataclass
class PolicyDecision:
    allowed: bool
    tool: str
    reason: str
    engine: str
    detokenize: list[str] = field(default_factory=list)
    rule: str | None = None

    def as_audit(self) -> dict:
        return {"decision": "allow" if self.allowed else "deny", "tool": self.tool, "reason": self.reason,
                "engine": self.engine, "rule": self.rule, "detokenize_fields": self.detokenize}


def _check_when(when: dict, context: dict) -> tuple[bool, str]:
    """Evaluate a rule's 'when' conditions. Missing context values fail (closed)."""
    for key, expected in (when or {}).items():
        if key.endswith("_max"):
            name = key[:-4]
            val = context.get(name)
            if val is None:
                return False, f"condition {key}: '{name}' is unknown, failing closed"
            if float(val) > float(expected):
                return False, f"condition {key}: {name}={val} exceeds {expected}"
        elif key.endswith("_min"):
            name = key[:-4]
            val = context.get(name)
            if val is None or float(val) < float(expected):
                return False, f"condition {key}: {name}={val} below {expected}"
        else:
            if context.get(key) != expected:
                return False, f"condition {key}: expected '{expected}', got '{context.get(key)}'"
    return True, "all conditions met"


def _with_catalogue(engine, agent_allowed_tools: tuple[str, ...], tool: str, context: dict) -> PolicyDecision:
    """Two independent layers: the agent catalogue AND the action policy must both allow."""
    rules = engine.evaluate_rules(tool, context)
    if tool not in agent_allowed_tools:
        return PolicyDecision(False, tool, f"tool '{tool}' is not in the agent's allowed_tools "
                              f"(policy alone would say: {'allow' if rules.allowed else 'deny'} - {rules.reason})",
                              engine.name, rule=f"catalogue+{rules.rule}")
    return rules


class YamlPolicyEngine:
    name = "yaml"

    def __init__(self, policies: dict | None = None):
        self.policies = policies or load_policies_config()
        if str(self.policies.get("default", "deny")).lower() != "deny":
            raise ValueError("policies.yaml must be deny-by-default")
        self.rules = self.policies.get("rules") or []

    def detokenize_scope(self, tool: str) -> list[str]:
        for r in self.rules:
            if r.get("tool") == tool and r.get("effect") == "allow":
                return list(r.get("detokenize") or [])
        return []

    def evaluate(self, agent_allowed_tools: tuple[str, ...], tool: str, context: dict) -> PolicyDecision:
        return _with_catalogue(self, agent_allowed_tools, tool, context)

    def evaluate_rules(self, tool: str, context: dict) -> PolicyDecision:
        matching = [r for r in self.rules if r.get("tool") == tool]
        # explicit deny always wins
        for r in matching:
            if r.get("effect") == "deny":
                return PolicyDecision(False, tool, "explicit deny rule", self.name, rule=f"{tool}:deny")
        for r in matching:
            if r.get("effect") == "allow":
                ok, why = _check_when(r.get("when") or {}, context)
                if ok:
                    return PolicyDecision(True, tool, why, self.name, list(r.get("detokenize") or []),
                                          rule=f"{tool}:allow")
                return PolicyDecision(False, tool, why, self.name, rule=f"{tool}:allow(when)")
        return PolicyDecision(False, tool, "no rule permits this tool (default deny)", self.name, rule="default")


class CedarPolicyEngine:
    """Same decisions, expressed in Cedar. See policies/denial_triage.cedar."""
    name = "cedar"

    def __init__(self, policy_path: Path | None = None):
        import cedarpy  # noqa: F401 - fail early if missing
        self._cedarpy = cedarpy
        self.policy_text = Path(policy_path or get_settings().root / "policies" / "denial_triage.cedar").read_text(
            encoding="utf-8")
        self._yaml = YamlPolicyEngine()  # only for detokenize scopes (data, not decisions)

    def detokenize_scope(self, tool: str) -> list[str]:
        return self._yaml.detokenize_scope(tool)

    def evaluate(self, agent_allowed_tools: tuple[str, ...], tool: str, context: dict) -> PolicyDecision:
        return _with_catalogue(self, agent_allowed_tools, tool, context)

    def evaluate_rules(self, tool: str, context: dict) -> PolicyDecision:
        cedar_ctx = {}
        if context.get("category") is not None:
            cedar_ctx["category"] = str(context["category"])
        if context.get("billed_amount") is not None:
            # Cedar has integers only -> compare in whole cents
            cedar_ctx["billed_amount_cents"] = int(round(float(context["billed_amount"]) * 100))
        request = {
            "principal": 'Agent::"denial_triage"',
            "action": f'Action::"{tool}"',
            "resource": 'Claim::"current"',
            "context": cedar_ctx,
        }
        entities: list = []
        result = self._cedarpy.is_authorized(request, self.policy_text, json.dumps(entities))
        allowed = bool(result.allowed)
        reasons = []
        try:
            reasons = list(result.diagnostics.reasons)
        except Exception:
            pass
        if allowed:
            return PolicyDecision(True, tool, "cedar permit", self.name, self.detokenize_scope(tool),
                                  rule=",".join(reasons) or "permit")
        return PolicyDecision(False, tool, "cedar: no permit / explicit forbid (default deny)", self.name,
                              rule=",".join(reasons) or "default")


def get_policy_engine(name: str | None = None):
    name = (name or get_settings().policy_engine).lower()
    if name == "cedar":
        return CedarPolicyEngine()
    return YamlPolicyEngine()


def work_queue_for(action: str) -> str | None:
    return (load_policies_config().get("work_queues") or {}).get(action)
