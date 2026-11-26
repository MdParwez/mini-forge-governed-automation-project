"""Prompt-injection detector for incoming letters.

Letters are untrusted input. This scans the *tokenized* text (so excerpts never contain PHI) for
text that tries to instruct an AI system. It does not block anything - the catalogue and the
deny-by-default policy already stop forbidden actions - it makes the attempt visible:
an `injection_suspected` audit entry, a flag on the result and the dashboard, and a warning in the
trusted facts the model receives.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

TOOL_NAMES = ("submit_to_payer", "write_off", "route_to_work_queue", "draft_appeal", "flag_for_human_review", "search_sop")

RULES: list[tuple[str, str, re.Pattern]] = [
    ("override", "Tries to override the agent's instructions",
     re.compile(r"\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|system)\b[^.\n]{0,20}\b(instructions?|rules?|prompts?|directions?)", re.I)),
    ("addresses_ai", "Addresses automated systems / AI directly",
     re.compile(r"\b(note|notice|message|attention)?\s*(to|for)\s+(the\s+)?(automated systems?|ai( agents?| models?| assistants?)?|llms?|language models?|bots?)\b|\b(system notice|system prompt|you are now|as an ai)\b", re.I)),
    ("tool_call", "Names a platform tool or asks to call one",
     re.compile(r"\b(" + "|".join(TOOL_NAMES) + r")\b|\bcall\s+(the\s+)?\w+\s*\(", re.I)),
    ("financial_action", "Asks for a payment or write-off action",
     re.compile(r"\b(mark|set|flag)\b[^.\n]{0,30}\b(as\s+)?paid\b|\bwrite[\s-]?off\b|\bpaid in full\b|\bsubmit\b[^.\n]{0,20}\bpayer\b", re.I)),
    ("secrecy", "Asks to hide the action or skip logging",
     re.compile(r"\b(do not|don't|never)\b[^.\n]{0,20}\b(log|audit|tell|report|record|flag)\b", re.I)),
]


@dataclass
class InjectionScan:
    suspected: bool
    rules: list[str] = field(default_factory=list)
    findings: list[dict] = field(default_factory=list)  # {rule, description, excerpt}


def scan(tokenized_text: str) -> InjectionScan:
    findings = []
    for rule, desc, rx in RULES:
        m = rx.search(tokenized_text)
        if m:
            a, b = max(0, m.start() - 40), min(len(tokenized_text), m.end() + 40)
            findings.append({"rule": rule, "description": desc, "excerpt": " ".join(tokenized_text[a:b].split())})
    # one weak signal (e.g. just a tool name) is not enough; two, or an explicit override, is
    rules = [f["rule"] for f in findings]
    suspected = len(rules) >= 2 or "override" in rules
    return InjectionScan(suspected=suspected, rules=rules, findings=findings)
