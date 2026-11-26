"""Model gateway - the ONLY code path that talks to an LLM.

For every call it:
  1. enforces the agent's per-run limits from agents.yaml (max_steps,
     max_tokens_per_run, max_cost_usd_per_run) - before and after the call;
  2. runs a last-chance PHI tripwire over the outbound payload: if any raw PHI
     value registered for this letter is present, the call is blocked (fail closed);
  3. logs the full (tokenized) request + response to logs/model_requests.jsonl, which
     the evaluation's leak scan reads;
  4. writes a model_call audit entry with model, tokens, cost, latency and correlation ID.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .audit import audit
from .catalogue import AgentSpec
from .config import get_settings, load_pricing
from .providers.base import Provider, ProviderResponse


class BudgetExceeded(Exception):
    pass


class GatewayBlocked(Exception):
    pass


@dataclass
class RunBudget:
    """Usage counters for one agent run (= one letter)."""
    agent: AgentSpec
    steps: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0
    reference_cost_usd: float = 0.0
    calls: list[dict] = field(default_factory=list)

    @property
    def tokens(self) -> int:
        return self.input_tokens + self.output_tokens

    @property
    def budget_cost(self) -> float:
        # Free models cost $0, so the cost cap is enforced on the reference (list) price
        # instead - that keeps the guard meaningful in every mode.
        return max(self.cost_usd, self.reference_cost_usd)


def build_provider() -> Provider:
    s = get_settings()
    if s.llm_provider == "mock":
        from .providers.mock import MockTriageModel
        return MockTriageModel(persona=s.mock_persona)
    if s.llm_provider in ("openai_compat", "groq", "gemini", "ollama", "openrouter", "litellm"):
        from .providers.openai_compat import OpenAICompatProvider
        return OpenAICompatProvider(s.llm_base_url, s.llm_api_key)
    if s.llm_provider in ("anthropic", "bedrock"):
        from .providers.anthropic_claude import AnthropicProvider
        return AnthropicProvider(bedrock=s.llm_provider == "bedrock")
    raise ValueError(f"unknown LLM_PROVIDER '{s.llm_provider}'")


class ModelGateway:
    def __init__(self, provider: Provider | None = None, model: str | None = None, run_id: str = ""):
        s = get_settings()
        self.provider = provider or build_provider()
        self.model = model or s.llm_model
        self.run_id = run_id
        pricing = load_pricing()
        self.prices = pricing.get("models") or {}
        self.reference_model = pricing.get("reference_model")
        self._log_lock = threading.Lock()

    def _price(self, model: str, tin: int, tout: int) -> float:
        p = self.prices.get(model)
        if not p:
            return 0.0
        return (tin * float(p["input"]) + tout * float(p["output"])) / 1_000_000

    def chat(self, *, correlation_id: str, document_id: str, messages: list[dict], tools: list[dict],
             budget: RunBudget, phi_guard: list[str], max_output_tokens: int = 1024) -> ProviderResponse:
        agent = budget.agent
        payload = json.dumps({"messages": messages, "tools": tools}, ensure_ascii=False)
        est_in = len(payload) // 4

        # ---- 1. limits (pre-call)
        why = None
        if budget.steps >= agent.max_steps:
            why = f"max_steps {agent.max_steps} reached"
        elif budget.tokens + est_in > agent.max_tokens_per_run:
            why = f"max_tokens_per_run {agent.max_tokens_per_run} would be exceeded (used {budget.tokens}, next ~{est_in})"
        elif budget.budget_cost >= agent.max_cost_usd_per_run:
            why = f"max_cost_usd_per_run {agent.max_cost_usd_per_run} reached"
        if why:
            audit("budget_exceeded", correlation_id, self.run_id, document_id, stage="pre_call", reason=why,
                  steps=budget.steps, tokens=budget.tokens, cost_usd=round(budget.budget_cost, 6))
            raise BudgetExceeded(why)

        # ---- 2. PHI tripwire
        low = payload.lower()
        hits = [v for v in phi_guard if v and len(v) >= 3 and v.lower() in low]
        if hits:
            audit("gateway_blocked", correlation_id, self.run_id, document_id,
                  reason="raw PHI detected in outbound model payload", hit_count=len(hits))
            raise GatewayBlocked("raw PHI detected in outbound payload")

        # ---- 3. call
        remaining = max(64, agent.max_tokens_per_run - budget.tokens - est_in)
        t0 = time.perf_counter()
        resp = self.provider.complete(self.model, messages, tools, min(max_output_tokens, remaining))
        latency_ms = int((time.perf_counter() - t0) * 1000)

        cost = self._price(self.model, resp.input_tokens, resp.output_tokens)
        ref_cost = self._price(self.reference_model, resp.input_tokens, resp.output_tokens) \
            if self.reference_model else 0.0
        budget.steps += 1
        budget.input_tokens += resp.input_tokens
        budget.output_tokens += resp.output_tokens
        budget.cost_usd += cost
        budget.reference_cost_usd += ref_cost
        call_info = {
            "step": budget.steps, "provider": self.provider.name, "model": self.model,
            "input_tokens": resp.input_tokens, "output_tokens": resp.output_tokens,
            "usage_estimated": resp.usage_estimated, "cost_usd": round(cost, 8),
            "reference_cost_usd": round(ref_cost, 8), "latency_ms": latency_ms,
            "tool_calls": [tc.name for tc in resp.tool_calls],
            "request_sha256": hashlib.sha256(payload.encode()).hexdigest()[:16],
        }
        budget.calls.append(call_info)

        # ---- 4. logs
        record = {
            "ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "run_id": self.run_id, "correlation_id": correlation_id, "document_id": document_id,
            **call_info,
            "request": {"messages": messages, "tools": [t["name"] for t in tools]},
            "response": {"content": resp.content,
                         "tool_calls": [{"name": tc.name, "arguments": tc.arguments} for tc in resp.tool_calls]},
        }
        with self._log_lock:
            with open(get_settings().model_requests_path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(record, ensure_ascii=False) + "\n")
        audit("model_call", correlation_id, self.run_id, document_id, **call_info,
              run_totals={"steps": budget.steps, "tokens": budget.tokens,
                          "cost_usd": round(budget.cost_usd, 8),
                          "reference_cost_usd": round(budget.reference_cost_usd, 8)})

        # ---- 1b. limits (post-call): a response that blew the budget is discarded
        if budget.tokens > agent.max_tokens_per_run or budget.budget_cost > agent.max_cost_usd_per_run:
            why = (f"run used {budget.tokens} tokens / ${budget.budget_cost:.5f}, over the limits "
                   f"({agent.max_tokens_per_run} tokens / ${agent.max_cost_usd_per_run})")
            audit("budget_exceeded", correlation_id, self.run_id, document_id, stage="post_call", reason=why)
            raise BudgetExceeded(why)
        return resp
