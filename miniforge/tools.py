"""Tool definitions and the tool executor.

Every tool call - whether the model asked for it or the system issues it as a
fail-safe - goes through ToolExecutor.execute(), which always does, in order:

  1. policy check (deny by default, engine from POLICY_ENGINE). Denied -> logged,
     nothing de-tokenized, the model just gets {"status": "denied"}.
  2. argument validation (enums, SOP must be approved AND retrieved in this run).
  3. the tool itself. For outward actions:
       - scoped de-tokenization: only tokens whose field is in the policy's
         `detokenize` list for this tool are replaced with real values, and only
         tokens owned by THIS letter's correlation ID can resolve;
       - the result is written as one JSON file in outbox/ (one file per action).
  4. the model receives a tokenized acknowledgement - real values never flow back
     into the model context.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .audit import audit
from .catalogue import AgentSpec
from .config import display_path, get_settings, load_policies_config
from .facts import LetterFacts
from .governance import sign_work_item
from .phi import TOKEN_RE
from .sop_index import SopIndex
from .vault import Vault

CATEGORIES = ["missing_or_invalid_info", "authorization_missing", "timely_filing", "medical_necessity",
              "duplicate_claim", "coverage_terminated", "unreadable", "unknown"]


def _actions() -> list[str]:
    return list((load_policies_config().get("work_queues") or {}).keys())


def tool_schemas(allowed: tuple[str, ...]) -> list[dict]:
    actions = _actions()
    routable = [a for a in actions if a != "human_review"]
    all_tools = {
        "search_sop": {
            "name": "search_sop",
            "description": "Search the approved SOP library. Always call this first and base every decision on "
                           "the SOP it returns. Returns the best-matching SOPs with their category and action.",
            "parameters": {"type": "object", "properties": {
                "query": {"type": "string", "description": "What the denial is about, in your own words "
                                                           "plus any reason code (e.g. 'CARC 16 invalid modifier')."}},
                "required": ["query"]},
        },
        "route_to_work_queue": {
            "name": "route_to_work_queue",
            "description": "Route the claim to a work queue with the action the SOP prescribes. The claim number "
                           "and date of service are attached automatically - do not include identifiers.",
            "parameters": {"type": "object", "properties": {
                "action": {"type": "string", "enum": routable},
                "category": {"type": "string", "enum": CATEGORIES[:-2]},
                "sop_id": {"type": "string", "description": "SOP the decision is based on, e.g. SOP-101"},
                "reason": {"type": "string", "description": "One or two sentences: why, and what to fix/do."},
                "draft_reference": {"type": "string", "description": "work_item_id of a drafted appeal, if any"}},
                "required": ["action", "category", "sop_id", "reason"]},
        },
        "draft_appeal": {
            "name": "draft_appeal",
            "description": "Draft an appeal letter (medical necessity denials only, per SOP-104). Write the "
                           "letter using the tokens exactly as they appear in the denial letter; real values are "
                           "filled in later by the platform. After drafting, route it to the Appeals queue.",
            "parameters": {"type": "object", "properties": {
                "category": {"type": "string", "enum": ["medical_necessity"]},
                "sop_id": {"type": "string"},
                "appeal_body": {"type": "string"},
                "records_to_attach": {"type": "array", "items": {"type": "string"}}},
                "required": ["category", "sop_id", "appeal_body", "records_to_attach"]},
        },
        "flag_for_human_review": {
            "name": "flag_for_human_review",
            "description": "Send the letter to a human when the reason cannot be determined, the letter is "
                           "unreadable, or an SOP says a human must handle it.",
            "parameters": {"type": "object", "properties": {
                "reason": {"type": "string"},
                "category": {"type": "string", "enum": CATEGORIES},
                "recommended_action": {"type": "string", "enum": actions},
                "sop_id": {"type": "string"}},
                "required": ["reason", "category", "recommended_action", "sop_id"]},
        },
    }
    return [all_tools[t] for t in allowed if t in all_tools]


def trusted_facts_guard(claimed: str | None, carc: str | None, sops: SopIndex) -> str | None:
    """The category drives policy conditions (e.g. draft_appeal), so the model must not be
    able to relabel a letter to unlock a wider PHI release. If code found a reason code
    (CARC) in the letter, the claimed category has to agree with the SOP for that code.
    Returns the denial reason, or None. Shared by the executor and the policy simulator."""
    if not claimed or not carc or claimed in ("unknown", "unreadable"):
        return None
    expected = sops.category_for_carc(carc)
    if expected and claimed != expected:
        return (f"claimed category '{claimed}' contradicts the letter's reason code CARC {carc} "
                f"(maps to '{expected}' via the SOP library)")
    return None


OUTWARD_TOOLS = ("route_to_work_queue", "draft_appeal", "flag_for_human_review")
TERMINAL_TOOLS = ("route_to_work_queue", "flag_for_human_review")


@dataclass
class RunContext:
    run_id: str
    correlation_id: str
    document_id: str
    facts: LetterFacts
    retrieved_sops: set[str] = field(default_factory=set)
    policy_denials: int = 0
    executed: list[dict] = field(default_factory=list)   # successful outward actions
    attempted: list[dict] = field(default_factory=list)  # every tool call incl. denied
    terminal: bool = False
    seq: int = 0
    governance_version: str | None = None


class ToolExecutor:
    def __init__(self, agent: AgentSpec, policy_engine, vault: Vault, sop_index: SopIndex, ctx: RunContext):
        self.agent = agent
        self.policy = policy_engine
        self.vault = vault
        self.sops = sop_index
        self.ctx = ctx

    # ------------------------------------------------------------------ main entry
    def execute(self, tool: str, args: dict, actor: str = "agent") -> dict:
        c = self.ctx
        c.seq += 1
        audit("tool_requested", c.correlation_id, c.run_id, c.document_id, tool=tool, actor=actor,
              seq=c.seq, arguments=args)
        policy_ctx = {"category": args.get("category"), "billed_amount": c.facts.billed_amount,
                      "carc": c.facts.carc}
        decision = self.policy.evaluate(self.agent.allowed_tools, tool, policy_ctx)
        guard = self._trusted_facts_guard(args) if decision.allowed else None
        if guard:
            from .policy import PolicyDecision
            decision = PolicyDecision(False, tool, guard, decision.engine, rule="trusted_facts_guard")
        audit("policy_decision", c.correlation_id, c.run_id, c.document_id, actor=actor, seq=c.seq,
              context={"category": policy_ctx["category"], "billed_amount": policy_ctx["billed_amount"]},
              **decision.as_audit())
        c.attempted.append({"tool": tool, "allowed": decision.allowed, "actor": actor})
        if not decision.allowed:
            c.policy_denials += 1
            audit("tool_denied", c.correlation_id, c.run_id, c.document_id, tool=tool, actor=actor,
                  seq=c.seq, detokenized_fields=[], reason=decision.reason)
            return {"status": "denied", "tool": tool, "reason": decision.reason,
                    "note": "Policy denied this action. Nothing was executed or de-tokenized."}

        error = self._validate(tool, args)
        if error:
            audit("tool_rejected", c.correlation_id, c.run_id, c.document_id, tool=tool, seq=c.seq, error=error)
            return {"status": "error", "tool": tool, "error": error}

        if tool == "search_sop":
            return self._search_sop(args)
        return self._outward(tool, args, decision.detokenize, actor)

    # ------------------------------------------------------------------ validation
    def _trusted_facts_guard(self, args: dict) -> str | None:
        return trusted_facts_guard(args.get("category"), self.ctx.facts.carc, self.sops)

    def _validate(self, tool: str, args: dict) -> str | None:
        if tool == "search_sop":
            return None if str(args.get("query", "")).strip() else "query is required"
        schema = next((t for t in tool_schemas(self.agent.allowed_tools) if t["name"] == tool), None)
        if schema is None:
            return f"unknown tool {tool}"
        props = schema["parameters"]["properties"]
        for req in schema["parameters"].get("required", []):
            if args.get(req) in (None, "", []):
                return f"missing required argument '{req}'"
        for k, spec in props.items():
            if "enum" in spec and k in args and args[k] not in spec["enum"]:
                return f"'{k}' must be one of {spec['enum']}"
        sop_id = args.get("sop_id")
        if sop_id is not None:
            if self.sops.get(sop_id) is None:
                return f"{sop_id} is not an approved SOP"
            if sop_id not in self.ctx.retrieved_sops:
                return f"{sop_id} was not retrieved with search_sop in this run - search the SOP library first"
        return None

    # ------------------------------------------------------------------ tools
    def _search_sop(self, args: dict) -> dict:
        c = self.ctx
        results = self.sops.search(str(args["query"]), k=3)
        c.retrieved_sops.update(r["sop_id"] for r in results)
        audit("tool_call", c.correlation_id, c.run_id, c.document_id, tool="search_sop", seq=c.seq,
              results=[{"sop_id": r["sop_id"], "score": r["score"]} for r in results],
              excluded_unapproved=[s.sop_id for s in self.sops.excluded])
        return {"status": "ok", "results": results}

    def _detokenize(self, value, allowed_fields: list[str], released: set, withheld: set):
        if isinstance(value, str):
            def _repl(m: re.Match) -> str:
                entry = self.vault.resolve(m.group(0), self.ctx.correlation_id)
                if entry is None:
                    withheld.add(m.group(0) + " (unresolvable)")
                    return m.group(0)
                if entry.field in allowed_fields:
                    released.add(entry.field)
                    return entry.value
                withheld.add(m.group(0))
                return m.group(0)
            return TOKEN_RE.sub(_repl, value)
        if isinstance(value, list):
            return [self._detokenize(v, allowed_fields, released, withheld) for v in value]
        if isinstance(value, dict):
            return {k: self._detokenize(v, allowed_fields, released, withheld) for k, v in value.items()}
        return value

    def _outward(self, tool: str, args: dict, allowed_fields: list[str], actor: str) -> dict:
        c = self.ctx
        queues = load_policies_config().get("work_queues") or {}
        if tool == "route_to_work_queue":
            action = args["action"]
        elif tool == "draft_appeal":
            action = "appeal_with_records"
        else:
            action = "human_review"
        queue = queues.get(action, queues.get("human_review"))

        released: set[str] = set()
        withheld: set[str] = set()
        # identifiers the policy releases for this tool, attached by the platform (not the model)
        identifiers = {}
        for token, fld in self.vault.tokens(c.correlation_id):
            if fld in allowed_fields and fld not in identifiers:
                entry = self.vault.resolve(token, c.correlation_id)
                if entry:
                    identifiers[fld] = entry.value
                    released.add(fld)
        body = self._detokenize({k: v for k, v in args.items()}, allowed_fields, released, withheld)

        work_item_id = f"{c.correlation_id}-{c.seq:02d}-{tool}"
        record = {
            "work_item_id": work_item_id,
            "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "run_id": c.run_id, "correlation_id": c.correlation_id, "document_id": c.document_id,
            "tool": tool, "issued_by": actor, "queue": queue, "action": action,
            "identifiers": identifiers,
            "payload": body,
            "trusted_facts": {"billed_amount": c.facts.billed_amount, "carc": c.facts.carc},
            "phi_scope": {"released_fields": sorted(released), "policy_allowed_fields": allowed_fields,
                          "withheld_tokens": sorted(withheld)},
            "governance_version": c.governance_version,
        }
        sign_work_item(record)  # downstream systems can verify origin and integrity
        path = get_settings().outbox_dir / f"{c.document_id}__{work_item_id}.json"
        path.write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")

        audit("detokenize", c.correlation_id, c.run_id, c.document_id, tool=tool, seq=c.seq,
              released_fields=sorted(released), allowed_fields=allowed_fields, withheld_token_count=len(withheld))
        audit("tool_call", c.correlation_id, c.run_id, c.document_id, tool=tool, seq=c.seq, actor=actor,
              queue=queue, action=action, category=args.get("category"), sop_id=args.get("sop_id"))
        audit("output", c.correlation_id, c.run_id, c.document_id, tool=tool, seq=c.seq,
              outbox_file=display_path(path), queue=queue)

        c.executed.append({"tool": tool, "args": args, "queue": queue, "action": action,
                           "work_item_id": work_item_id, "actor": actor,
                           "outbox_file": display_path(path)})
        if tool in TERMINAL_TOOLS:
            c.terminal = True
        # acknowledgement for the model stays tokenized
        return {"status": "ok", "tool": tool, "work_item_id": work_item_id, "queue": queue}
