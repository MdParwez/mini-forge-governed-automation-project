"""Real-LLM adapters, tested offline with a fake HTTP transport (no API key, no cost)."""
import json

import httpx

from miniforge.providers.anthropic_claude import _to_anthropic
from miniforge.providers.openai_compat import OpenAICompatProvider

MSGS = [
    {"role": "system", "content": "sys"},
    {"role": "user", "content": "letter"},
    {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "name": "search_sop", "arguments": {"query": "q"}}]},
    {"role": "tool", "tool_call_id": "c1", "name": "search_sop", "content": "{\"status\": \"ok\"}"},
]
TOOLS = [{"name": "search_sop", "description": "d", "parameters": {"type": "object", "properties": {}}}]


def test_openai_compat_round_trip():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        seen["auth"] = request.headers.get("authorization")
        return httpx.Response(200, json={
            "model": "llama-3.3-70b-versatile",
            "choices": [{"message": {"content": None, "tool_calls": [{
                "id": "c2", "type": "function",
                "function": {"name": "route_to_work_queue", "arguments": "{\"action\": \"verify_eligibility\"}"}}]}}],
            "usage": {"prompt_tokens": 321, "completion_tokens": 45}})

    p = OpenAICompatProvider("https://example.test/v1", api_key="k")
    p.client = httpx.Client(transport=httpx.MockTransport(handler))
    r = p.complete("llama-3.3-70b-versatile", MSGS, TOOLS, 256)
    assert r.tool_calls[0].name == "route_to_work_queue"
    assert r.tool_calls[0].arguments == {"action": "verify_eligibility"}
    assert (r.input_tokens, r.output_tokens) == (321, 45)
    body = seen["body"]
    assert seen["auth"] == "Bearer k" and body["tools"][0]["type"] == "function"
    assert body["messages"][2]["tool_calls"][0]["function"]["arguments"] == "{\"query\": \"q\"}"
    assert body["messages"][3] == {"role": "tool", "tool_call_id": "c1", "content": "{\"status\": \"ok\"}"}


def test_anthropic_message_conversion():
    system, msgs = _to_anthropic(MSGS)
    assert system == "sys"
    assert msgs[1]["content"][0] == {"type": "tool_use", "id": "c1", "name": "search_sop", "input": {"query": "q"}}
    assert msgs[2]["role"] == "user" and msgs[2]["content"][0]["type"] == "tool_result"


def test_openai_compat_retries_rate_limits(monkeypatch):
    import miniforge.providers.openai_compat as oc
    monkeypatch.setattr(oc.time, "sleep", lambda s: None)
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        if calls["n"] < 4:
            return httpx.Response(429, headers={"retry-after": "1"}, json={"error": "rate limited"})
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}], "usage": {}})

    p = OpenAICompatProvider("https://example.test/v1")
    p.client = httpx.Client(transport=httpx.MockTransport(handler))
    assert p.complete("m", MSGS, TOOLS, 16).content == "ok" and calls["n"] == 4
