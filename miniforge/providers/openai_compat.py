"""Any OpenAI-compatible /chat/completions endpoint with tool calling.

Free options that work with this adapter (set LLM_BASE_URL / LLM_MODEL / LLM_API_KEY):
  * Groq free tier        https://api.groq.com/openai/v1            openai/gpt-oss-120b
  * Google AI Studio      https://generativelanguage.googleapis.com/v1beta/openai/   gemini-2.5-flash
  * Ollama (local, free)  http://localhost:11434/v1                  qwen2.5:7b
  * LiteLLM proxy         http://localhost:4000                      (see docker-compose.yml)
"""
from __future__ import annotations

import json
import time

import httpx

from .base import Provider, ProviderResponse, ToolCall


def _to_openai_messages(messages: list[dict]) -> list[dict]:
    out = []
    for m in messages:
        if m["role"] == "assistant" and m.get("tool_calls"):
            out.append({"role": "assistant", "content": m.get("content") or None, "tool_calls": [
                {"id": tc["id"], "type": "function",
                 "function": {"name": tc["name"], "arguments": json.dumps(tc["arguments"])}}
                for tc in m["tool_calls"]]})
        elif m["role"] == "tool":
            out.append({"role": "tool", "tool_call_id": m["tool_call_id"], "content": m["content"]})
        else:
            out.append({"role": m["role"], "content": m["content"]})
    return out


class OpenAICompatProvider(Provider):
    name = "openai_compat"

    def __init__(self, base_url: str, api_key: str = "", timeout: float = 60.0):
        if not base_url:
            raise ValueError("LLM_BASE_URL is required for LLM_PROVIDER=openai_compat")
        self.url = base_url.rstrip("/") + "/chat/completions"
        self.headers = {"Content-Type": "application/json"}
        if api_key:
            self.headers["Authorization"] = f"Bearer {api_key}"
        self.client = httpx.Client(timeout=timeout)

    def complete(self, model, messages, tools, max_tokens):
        body = {
            "model": model,
            "messages": _to_openai_messages(messages),
            "tools": [{"type": "function", "function": t} for t in tools],
            "tool_choice": "auto",
            "temperature": 0,
            "max_tokens": max_tokens,
        }
        # Free tiers rate-limit per minute: wait and retry (honouring retry-after) before giving up.
        # If it still fails, the agent loop's fail-safe sends the letter to human review.
        max_attempts = 8
        for attempt in range(max_attempts):
            r = self.client.post(self.url, headers=self.headers, json=body)
            if r.status_code in (429, 500, 502, 503) and attempt < max_attempts - 1:
                try:
                    wait = float(r.headers.get("retry-after", 0))
                except ValueError:
                    wait = 0.0
                time.sleep(min(60.0, max(wait, 2.0 * (attempt + 1))))
                continue
            r.raise_for_status()
            break
        data = r.json()
        msg = data["choices"][0]["message"]
        calls = []
        for tc in msg.get("tool_calls") or []:
            fn = tc.get("function", {})
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {"_unparseable_arguments": fn.get("arguments")}
            calls.append(ToolCall(id=tc.get("id") or f"call_{len(calls)}", name=fn.get("name", ""), arguments=args))
        usage = data.get("usage") or {}
        return ProviderResponse(content=msg.get("content") or "", tool_calls=calls,
                                input_tokens=int(usage.get("prompt_tokens", 0)),
                                output_tokens=int(usage.get("completion_tokens", 0)),
                                raw_model=data.get("model", model))
