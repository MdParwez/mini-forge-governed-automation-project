"""Provider interface. Messages use the common OpenAI-style chat shape:

  {"role": "system"|"user"|"assistant"|"tool", "content": str,
   "tool_calls": [{"id", "name", "arguments": {...}}],   # assistant only
   "tool_call_id": str, "name": str}                     # tool only
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict


@dataclass
class ProviderResponse:
    content: str
    tool_calls: list[ToolCall] = field(default_factory=list)
    input_tokens: int = 0
    output_tokens: int = 0
    usage_estimated: bool = False
    raw_model: str = ""


class Provider:
    name = "base"

    def complete(self, model: str, messages: list[dict], tools: list[dict], max_tokens: int) -> ProviderResponse:
        raise NotImplementedError
