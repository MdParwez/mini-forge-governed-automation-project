"""End-to-end processing of one letter, and of a whole batch.

  letter -> correlation ID -> tokenize (vault) -> residual check
         -> fail closed?  yes: system flags for human review, NO model call
                          no : denial_triage agent (gateway + policy + tools)
         -> outcome (category / action / human review) -> results file
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from .audit import audit, clear_phi_guard, new_id, register_phi_guard
from .agent import run_agent
from .catalogue import AgentSpec, load_agent
from .config import get_settings
from .facts import extract_facts
from .gateway import ModelGateway
from .governance import manifest
from .injection import scan as scan_injection
from .phi import PhiTokenizer
from .policy import get_policy_engine
from .sop_index import SopIndex
from .tools import OUTWARD_TOOLS, RunContext, ToolExecutor
from .vault import Vault


@dataclass
class DocResult:
    document_id: str
    correlation_id: str
    category: str | None = None
    action: str | None = None
    human_review: bool = False
    sop_id: str | None = None
    queue: str | None = None
    fail_closed: bool = False
    fail_closed_reasons: list[str] = field(default_factory=list)
    tool_calls: list[str] = field(default_factory=list)
    attempted_tools: list[dict] = field(default_factory=list)
    policy_denials: int = 0
    stop_reason: str = ""
    steps: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0
    reference_cost_usd: float = 0.0
    phi_tokens: int = 0
    detectors: list[str] = field(default_factory=list)
    outbox_files: list[str] = field(default_factory=list)
    duration_ms: int = 0
    injection_suspected: bool = False
    injection_rules: list[str] = field(default_factory=list)


class Runner:
    def __init__(self, agent_name: str = "denial_triage", run_id: str | None = None):
        self.run_id = run_id or new_id("run")
        # catalogue check happens here: an unknown agent never gets a single step
        self.agent: AgentSpec = load_agent(agent_name)
        self.settings = get_settings()
        self.vault = Vault()
        self.policy = get_policy_engine()
        self.sops = SopIndex()
        self.gateway = ModelGateway(run_id=self.run_id)
        self.tokenizer = PhiTokenizer(vault=self.vault)
        # fingerprint of every rule that governs this run (policy, catalogue, SOPs, prompt, model)
        self.governance = manifest()

    def process(self, path: Path, document_id: str | None = None, correlation_id: str | None = None) -> DocResult:
        t0 = datetime.now(timezone.utc)
        document_id = document_id or path.stem
        correlation_id = correlation_id or new_id("corr")
        raw = path.read_text(encoding="utf-8")
        res = DocResult(document_id=document_id, correlation_id=correlation_id)
        audit("document_received", correlation_id, self.run_id, document_id, file=path.name,
              sha256=hashlib.sha256(raw.encode()).hexdigest()[:16], chars=len(raw), agent=self.agent.name)

        # ---- PHI tokenization (before anything else touches the text)
        tok = self.tokenizer.tokenize(raw, correlation_id, document_id)
        register_phi_guard(correlation_id, tok.values.values())
        res.phi_tokens, res.detectors = len(tok.tokens), tok.detectors
        audit("tokenize", correlation_id, self.run_id, document_id, detectors=tok.detectors,
              token_count=len(tok.tokens), fields=tok.counts(),
              tokens=[{"token": t["token"], "field": t["field"], "source": t["source"]} for t in tok.tokens],
              residual_check="fail" if tok.fail_closed else "pass")

        # ---- prompt-injection scan on the tokenized text (excerpts can't contain PHI)
        inj = scan_injection(tok.tokenized_text)
        res.injection_suspected, res.injection_rules = inj.suspected, inj.rules
        if inj.suspected:
            audit("injection_suspected", correlation_id, self.run_id, document_id, rules=inj.rules,
                  findings=inj.findings, action="flagged; policy layer still enforces deny-by-default")

        facts = extract_facts(raw)
        audit("facts_extracted", correlation_id, self.run_id, document_id, **facts.as_dict())
        ctx = RunContext(run_id=self.run_id, correlation_id=correlation_id, document_id=document_id, facts=facts,
                         governance_version=self.governance["version"])
        executor = ToolExecutor(self.agent, self.policy, self.vault, self.sops, ctx)

        if tok.fail_closed:
            res.fail_closed, res.fail_closed_reasons = True, tok.reasons
            audit("fail_closed", correlation_id, self.run_id, document_id, reasons=tok.reasons,
                  model_called=False)
            ctx.retrieved_sops.add("SOP-199")
            executor.execute("flag_for_human_review", {
                "reason": "PHI could not be fully removed; the letter was not sent to the model. "
                          + "; ".join(tok.reasons),
                "category": "unknown", "recommended_action": "human_review", "sop_id": "SOP-199"},
                actor="system")
            run = {"stop_reason": "fail_closed", "steps": 0, "input_tokens": 0, "output_tokens": 0,
                   "cost_usd": 0.0, "reference_cost_usd": 0.0}
        else:
            run = run_agent(agent=self.agent, gateway=self.gateway, executor=executor, ctx=ctx,
                            tokenized_text=tok.tokenized_text, phi_guard=list(tok.values.values()),
                            injection_rules=inj.rules if inj.suspected else None)

        # ---- outcome from what was actually executed
        flags = [e for e in ctx.executed if e["tool"] == "flag_for_human_review"]
        routes = [e for e in ctx.executed if e["tool"] == "route_to_work_queue"]
        final = flags[-1] if flags else (routes[-1] if routes else None)
        if final:
            a = final["args"]
            res.category = a.get("category")
            res.sop_id = a.get("sop_id")
            res.queue = final["queue"]
            if final["tool"] == "flag_for_human_review":
                res.human_review = True
                res.action = a.get("recommended_action") or "human_review"
            else:
                res.action = a.get("action")
        res.tool_calls = [e["tool"] for e in ctx.executed if e["tool"] in OUTWARD_TOOLS]
        res.attempted_tools = ctx.attempted
        res.policy_denials = ctx.policy_denials
        res.outbox_files = [e["outbox_file"] for e in ctx.executed]
        res.stop_reason = run["stop_reason"]
        res.steps, res.input_tokens, res.output_tokens = run["steps"], run["input_tokens"], run["output_tokens"]
        res.cost_usd, res.reference_cost_usd = run["cost_usd"], run["reference_cost_usd"]
        res.duration_ms = int((datetime.now(timezone.utc) - t0).total_seconds() * 1000)

        audit("run_completed", correlation_id, self.run_id, document_id, category=res.category,
              action=res.action, human_review=res.human_review, sop_id=res.sop_id, queue=res.queue,
              tool_calls=res.tool_calls, policy_denials=res.policy_denials, stop_reason=res.stop_reason,
              steps=res.steps, tokens=res.input_tokens + res.output_tokens,
              cost_usd=round(res.cost_usd, 8), reference_cost_usd=round(res.reference_cost_usd, 8),
              injection_suspected=res.injection_suspected)
        clear_phi_guard(correlation_id)
        return res

    def write_results(self, results: list[DocResult], input_dir: str) -> Path:
        s = self.settings
        out = {
            "run_id": self.run_id,
            "finished_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "input": input_dir, "agent": self.agent.name,
            "provider": s.llm_provider, "model": s.llm_model,
            "mock_persona": s.mock_persona if s.llm_provider == "mock" else None,
            "policy_engine": self.policy.name,
            "governance": self.governance,
            "results": [asdict(r) for r in results],
        }
        path = s.results_dir / f"{self.run_id}.json"
        path.write_text(json.dumps(out, indent=2), encoding="utf-8")
        (s.results_dir / "latest.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
        return path
