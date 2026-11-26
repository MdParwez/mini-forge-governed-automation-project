"""Pre-approved agent catalogue (config/agents.yaml).

The runner may only start agents listed here, and an agent may only call the
tools listed under its allowed_tools. Anything else is refused.
"""
from __future__ import annotations

from dataclasses import dataclass

from .config import load_agents_config


class AgentNotInCatalogue(Exception):
    pass


@dataclass(frozen=True)
class AgentSpec:
    name: str
    description: str
    allowed_tools: tuple[str, ...]
    max_steps: int
    max_tokens_per_run: int
    max_cost_usd_per_run: float


def load_agent(name: str) -> AgentSpec:
    agents = (load_agents_config() or {}).get("agents") or {}
    if name not in agents:
        raise AgentNotInCatalogue(
            f"agent '{name}' is not in the pre-approved catalogue (config/agents.yaml); "
            f"approved agents: {sorted(agents)}")
    a = agents[name]
    return AgentSpec(
        name=name,
        description=a.get("description", ""),
        allowed_tools=tuple(a.get("allowed_tools") or ()),
        max_steps=int(a["max_steps"]),
        max_tokens_per_run=int(a["max_tokens_per_run"]),
        max_cost_usd_per_run=float(a["max_cost_usd_per_run"]),
    )
