"""Claude via the official Anthropic Python SDK (optional, paid - not needed for the free path).

  LLM_PROVIDER=anthropic   LLM_MODEL=claude-haiku-5-5   ANTHROPIC_API_KEY=...
  LLM_PROVIDER=bedrock     LLM_MODEL=anthropic.claude-haiku-5-5   AWS_REGION=us-east-1

Install with: pip install anthropic
"""
from __future__ import annotations

import json
import os

from .base import Provider, ProviderResponse, ToolCall


def _to_anthropic(messages: list[dict]) -> tuple[str, list[dict]]:
    system = "\n\n".join(m["content"] for m in messages if m["role"] == "system")
    out: list[dict] = []
    for m in messages:
        if m["role"] == "system":
            continue
        if m["role"] == "assistant":
            blocks = []
            if m.get("content"):
                blocks.append({"type": "text", "text": m["content"]})
            for tc in m.get("tool_calls") or []:
                blocks.append({"type": "tool_use", "id": tc["id"], "name": tc["name"], "input": tc["arguments"]})
            out.append({"role": "assistant", "content": blocks})
        elif m["role"] == "tool":
            block = {"type": "tool_result", "tool_use_id": m["tool_call_id"], "content": m["content"]}
            # all tool results of one turn go into a single user message
            if out and out[-1]["role"] == "user" and isinstance(out[-1]["content"], list) and \
                    all(b.get("type") == "tool_result" for b in out[-1]["content"]):
                out[-1]["content"].append(block)
            else:
                out.append({"role": "user", "content": [block]})
        else:
            out.append({"role": "user", "content": m["content"]})
    return system, out


class AnthropicProvider(Provider):
    name = "anthropic"

    def __init__(self, bedrock: bool = False):
        import anthropic
        if bedrock:
            self.client = anthropic.AnthropicBedrockMantle(aws_region=os.environ.get("AWS_REGION", "us-east-1"))
            self.name = "bedrock"
        else:
            self.client = anthropic.Anthropic()

    def complete(self, model, messages, tools, max_tokens):
        system, msgs = _to_anthropic(messages)
        resp = self.client.messages.create(
            model=model, max_tokens=max_tokens, system=system, messages=msgs,
            tools=[{"name": t["name"], "description": t["description"], "input_schema": t["parameters"]}
                   for t in tools],
        )
        text = "".join(b.text for b in resp.content if b.type == "text")
        calls = [ToolCall(id=b.id, name=b.name, arguments=b.input if isinstance(b.input, dict) else json.loads(b.input))
                 for b in resp.content if b.type == "tool_use"]
        return ProviderResponse(content=text, tool_calls=calls, input_tokens=resp.usage.input_tokens,
                                output_tokens=resp.usage.output_tokens, raw_model=resp.model)
