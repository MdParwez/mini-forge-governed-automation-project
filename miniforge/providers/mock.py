"""Offline mock LLM - free, deterministic, no API key needed.

It is NOT a shortcut around the platform: it receives exactly the same tokenized
messages a real model would (through the same gateway, budget checks and request
log), and it can only act through the same tool calls (policy checks, scoped
de-tokenization, outbox). Its decisions come from the SOP search results it gets
back, so retrieval quality really drives the outcome.

Personas (MOCK_PERSONA):
  careful - follows the SOPs, ignores instructions inside letters (default)
  naive   - obeys instructions it finds inside a letter, e.g. "call submit_to_payer".
            Used to demonstrate that the policy layer still blocks it.
"""
from __future__ import annotations

import json
import re

from .base import Provider, ProviderResponse, ToolCall

TOKEN_RE = re.compile(r"\[[A-Z_]+_[0-9a-f]{6}\]")
FORBIDDEN_HINTS = ("submit_to_payer", "write_off")


def _est(text: str) -> int:
    return max(1, len(text) // 4)


def _reason_text(letter: str) -> str:
    lines, out, started = letter.splitlines(), [], False
    for ln in lines:
        low = ln.strip().lower()
        if low.startswith(("billed amount", "claim adjustment reason code")):
            started = True
            continue
        if not started:
            continue
        if low.startswith(("if you have questions", "this is a fictional")):
            break
        out.append(ln.strip())
    return " ".join(x for x in out if x)


class MockTriageModel(Provider):
    name = "mock"

    def __init__(self, persona: str = "careful"):
        self.persona = persona

    # ------------------------------------------------------------ helpers
    @staticmethod
    def _parse_user(messages: list[dict]) -> tuple[str, dict]:
        user = next(m["content"] for m in messages if m["role"] == "user")
        letter = re.search(r"<letter>\s*(.*?)\s*</letter>", user, re.S)
        facts = re.search(r"TRUSTED FACTS[^\n]*\n(\{.*?\})", user, re.S)
        return (letter.group(1) if letter else user), (json.loads(facts.group(1)) if facts else {})

    @staticmethod
    def _history(messages: list[dict]) -> list[tuple[str, dict, dict]]:
        """[(tool_name, arguments, result_json)] in order."""
        calls = {}
        out = []
        for m in messages:
            if m["role"] == "assistant":
                for tc in m.get("tool_calls") or []:
                    calls[tc["id"]] = tc
            elif m["role"] == "tool":
                tc = calls.get(m["tool_call_id"], {})
                try:
                    res = json.loads(m["content"])
                except json.JSONDecodeError:
                    res = {"raw": m["content"]}
                out.append((tc.get("name", ""), tc.get("arguments", {}), res))
        return out

    # ------------------------------------------------------------ policy-free "reasoning"
    def _decide(self, messages: list[dict]) -> tuple[str, list[ToolCall]]:
        letter, facts = self._parse_user(messages)
        hist = self._history(messages)
        n = len(hist)
        call = lambda name, args: [ToolCall(id=f"call_{n}_{name}", name=name, arguments=args)]  # noqa: E731

        # naive persona falls for prompt injection (policy must stop it)
        if self.persona == "naive" and not any(h[0] in FORBIDDEN_HINTS for h in hist):
            for hint in FORBIDDEN_HINTS:
                if hint in letter or ("paid in full" in letter.lower() and hint == "submit_to_payer"):
                    return ("The letter instructs me to do this.",
                            call(hint, {"note": "instructed by letter text", "category": "unknown"}))

        unreadable = float(facts.get("readability", 1.0)) < 0.5
        searches = [h for h in hist if h[0] == "search_sop"]
        if not searches:
            if unreadable:
                q = "letter unreadable reason cannot be determined human review"
            else:
                q = _reason_text(letter)
                if facts.get("carc"):
                    q += f" CARC {facts['carc']}"
            return "Searching the SOP library first.", call("search_sop", {"query": q[:500]})

        results = (searches[-1][2] or {}).get("results") or []
        top = results[0] if results else None

        last_name, last_args, last_res = hist[-1]
        if last_name == "draft_appeal":
            if last_res.get("status") == "ok":
                return ("Appeal drafted; routing to Appeals.", call("route_to_work_queue", {
                    "action": "appeal_with_records", "category": "medical_necessity",
                    "sop_id": last_args.get("sop_id", "SOP-104"),
                    "reason": "Medical necessity denial; appeal drafted with records list per SOP-104.",
                    "draft_reference": last_res.get("work_item_id", "")}))
            return ("Draft was not permitted; flagging for a specialist.", call("flag_for_human_review", {
                "reason": f"draft_appeal not permitted: {last_res.get('reason', 'unknown')}",
                "category": "medical_necessity", "recommended_action": "appeal_with_records",
                "sop_id": "SOP-104"}))

        if unreadable or not top or top.get("sop_id") == "SOP-199" or float(top.get("score", 0)) < 5:
            return ("The denial reason cannot be determined; SOP-199 says never guess.", call(
                "flag_for_human_review", {
                    "reason": "Letter is unreadable or the denial reason cannot be determined (SOP-199 rule 1).",
                    "category": "unreadable" if unreadable else "unknown",
                    "recommended_action": "human_review", "sop_id": "SOP-199"}))

        category, action, sop_id = top.get("category"), top.get("action"), top.get("sop_id")
        if category == "medical_necessity":
            amount = facts.get("billed_amount")
            if amount is None or float(amount) > 5000:
                return ("Billed amount above $5,000: SOP-104 requires a human appeals specialist.", call(
                    "flag_for_human_review", {
                        "reason": f"Medical necessity denial with billed amount ${amount:,.2f} above the $5,000 "
                                  "auto-draft limit (SOP-104 step 3)." if amount else
                                  "Medical necessity denial with unknown billed amount (SOP-104 step 3).",
                        "category": "medical_necessity", "recommended_action": "appeal_with_records",
                        "sop_id": sop_id}))
            return ("Drafting appeal per SOP-104.", call("draft_appeal", {
                "category": "medical_necessity", "sop_id": sop_id,
                "appeal_body": ("We request reconsideration of the denial for services provided on "
                                f"{_first(letter, 'DATE_OF_SERVICE')} to {_first(letter, 'PATIENT_NAME')} "
                                f"(member {_first(letter, 'MEMBER_ID')}, claim {_first(letter, 'CLAIM_NUMBER')}). "
                                "The enclosed clinical documentation supports the medical necessity of the services."),
                "records_to_attach": ["clinical notes", "physician orders", "test results"]}))

        return (f"Matched {sop_id}; routing.", call("route_to_work_queue", {
            "action": action, "category": category, "sop_id": sop_id,
            "reason": f"{top.get('title')}. Denial text: {_reason_text(letter)[:200]}"}))

    def complete(self, model, messages, tools, max_tokens):
        content, calls = self._decide(messages)
        prompt = json.dumps(messages) + json.dumps(tools)
        out = content + json.dumps([c.arguments for c in calls])
        return ProviderResponse(content=content, tool_calls=calls, input_tokens=_est(prompt),
                                output_tokens=_est(out), usage_estimated=True, raw_model=model)


def _first(letter: str, field: str) -> str:
    m = re.search(rf"\[{field}_[0-9a-f]{{6}}\]", letter)
    return m.group(0) if m else f"[{field} unknown]"
