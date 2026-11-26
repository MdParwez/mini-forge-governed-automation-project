"""Trusted, deterministic facts parsed from a letter by code (not by the model).

These are non-PHI values the policy engine needs (billed amount, reason code) plus
a readability score. Because they come from code, a prompt-injected model cannot
lie its way past a policy condition such as `billed_amount_max: 5000`.
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass

AMOUNT_RE = re.compile(r"billed\s+amount\s*:\s*\$?\s*([0-9][0-9,]*(?:\.\d{1,2})?)\s*$", re.I | re.M)
CARC_RE = re.compile(r"(?:claim\s+adjustment\s+reason\s+code|reason\s+code|carc)\s*:?\s*(\d{1,3})\b", re.I)
PAYER_RE = re.compile(r"^\s*(\S.*?)\s*$", re.M)
BOILERPLATE = ("if you have questions", "this is a fictional document")


@dataclass
class LetterFacts:
    billed_amount: float | None
    carc: str | None
    payer: str | None
    readability: float          # 0..1 share of normal words in the denial reason text
    reason_text_chars: int

    def as_dict(self) -> dict:
        return asdict(self)


def _reason_text(text: str) -> str:
    """The free-text body (after the header block, before boilerplate)."""
    lines = text.splitlines()
    body, seen_amount = [], False
    for ln in lines:
        low = ln.lower().strip()
        if low.startswith(("billed amount", "claim adjustment reason code")):
            seen_amount = True
            continue
        if not seen_amount:
            continue
        if any(low.startswith(b) for b in BOILERPLATE):
            break
        body.append(ln)
    return " ".join(body).strip()


def extract_facts(text: str) -> LetterFacts:
    amt = None
    m = AMOUNT_RE.search(text)
    if m:
        try:
            amt = float(m.group(1).replace(",", ""))
        except ValueError:
            amt = None
    c = CARC_RE.search(text)
    payer = next((m.group(1) for m in PAYER_RE.finditer(text)), None)
    reason = _reason_text(text)
    words = re.findall(r"\S+", reason)
    clean = [w for w in words if re.fullmatch(r"[A-Za-z][A-Za-z'\-]*[.,;:]?|\[[A-Z_]+_[0-9a-f]{6}\][.,;:]?|"
                                              r"\$?[0-9][0-9,.]*[.,;:]?|[A-Za-z]+/[A-Za-z]+", w)]
    readability = (len(clean) / len(words)) if words else 0.0
    return LetterFacts(billed_amount=amt, carc=c.group(1) if c else None, payer=payer,
                       readability=round(readability, 2), reason_text_chars=len(reason))
