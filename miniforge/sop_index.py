"""SOP library search (search_sop tool).

A small, dependency-free BM25 keyword index over the SOP markdown files.
Only SOPs whose front matter says `status: approved` are indexed; drafts (e.g.
SOP-110 "write-offs") are skipped and recorded so the run can show they were excluded.
"""
from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import yaml

from .config import get_settings

_STOP = set("""a an and are as at be by for from has have if in into is it its of on or that the this to was
were will with not no do does any each per their they which when may must only only than then there these
""".split())
# light synonym expansion so letters that only *describe* the reason still match
_SYNONYMS = {
    "precertification": ["authorization"], "preauthorization": ["authorization"], "approval": ["authorization"],
    "authorisation": ["authorization"], "auth": ["authorization"], "approved": ["authorization"],
    "necessity": ["necessary"], "necessary": ["necessity"],
    "eligible": ["eligibility", "coverage"], "eligibility": ["coverage"], "terminated": ["ended", "coverage"],
    "ended": ["terminated", "coverage"], "policy": ["coverage"],
    "duplicate": ["duplicate"], "previously": ["duplicate"],
    "expired": ["timely", "filing"], "late": ["timely", "filing"], "limit": ["timely"],
    "modifier": ["invalid", "information"], "missing": ["invalid", "information"], "lacks": ["missing", "information"],
    "unreadable": ["unreadable", "determined"], "illegible": ["unreadable"],
}


def _tokens(text: str) -> list[str]:
    words = [w for w in re.findall(r"[a-z0-9]+", text.lower()) if w not in _STOP and len(w) > 1]
    out = []
    for w in words:
        out.append(w)
        if len(w) > 4 and w.endswith("s"):
            out.append(w[:-1])
        out.extend(_SYNONYMS.get(w, []))
    return out


@dataclass
class Sop:
    sop_id: str
    title: str
    status: str
    path: Path
    body: str
    action: str | None
    category: str | None

    def snippet(self, n: int = 700) -> str:
        return self.body if len(self.body) <= n else self.body[:n] + "..."


def _parse(path: Path) -> Sop:
    raw = path.read_text(encoding="utf-8")
    meta, body = {}, raw
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n(.*)$", raw, re.S)
    if m:
        meta = yaml.safe_load(m.group(1)) or {}
        body = m.group(2).strip()
    title_m = re.search(r"^#\s*(.+)$", body, re.M)
    title = title_m.group(1).strip() if title_m else path.stem
    sop_id_m = re.search(r"SOP-\d+", path.name)
    action_m = re.search(r"^Action:\s*([a-z_]+)", body, re.M)
    # SOP-104_medical_necessity.md -> category "medical_necessity" (general rules have none)
    cat_m = re.match(r"SOP-\d+_([a-z_]+)\.md$", path.name)
    category = cat_m.group(1) if cat_m and action_m else None
    return Sop(sop_id=sop_id_m.group(0) if sop_id_m else path.stem, title=title,
               status=str(meta.get("status", "unknown")).lower(), path=path, body=body,
               action=action_m.group(1) if action_m else None, category=category)


class SopIndex:
    def __init__(self, sops_dir: Path | None = None, k1: float = 1.5, b: float = 0.75):
        self.dir = Path(sops_dir or get_settings().sops_dir)
        all_sops = [_parse(p) for p in sorted(self.dir.glob("*.md"))]
        self.indexed = [s for s in all_sops if s.status == "approved"]
        self.excluded = [s for s in all_sops if s.status != "approved"]
        self.k1, self.b = k1, b
        self._docs = [_tokens(s.title + " " + s.title + " " + s.body) for s in self.indexed]
        self._tf = [Counter(d) for d in self._docs]
        self._avgdl = sum(len(d) for d in self._docs) / max(1, len(self._docs))
        df: Counter = Counter()
        for d in self._docs:
            df.update(set(d))
        n = len(self._docs)
        self._idf = {t: math.log(1 + (n - f + 0.5) / (f + 0.5)) for t, f in df.items()}

    def category_for_carc(self, carc: str) -> str | None:
        """'50' -> 'medical_necessity', using the 'CARC nn' in approved SOP titles."""
        for s in self.indexed:
            m = re.search(r"CARC\s*(\d+)", s.title)
            if m and m.group(1) == str(carc).strip() and s.category:
                return s.category
        return None

    def get(self, sop_id: str) -> Sop | None:
        return next((s for s in self.indexed if s.sop_id == sop_id), None)

    def search(self, query: str, k: int = 3) -> list[dict]:
        q = _tokens(query)
        scored = []
        for i, s in enumerate(self.indexed):
            tf, dl = self._tf[i], len(self._docs[i])
            score = 0.0
            for t in q:
                if t not in tf:
                    continue
                f = tf[t]
                score += self._idf.get(t, 0) * f * (self.k1 + 1) / (f + self.k1 * (1 - self.b + self.b * dl / self._avgdl))
            # explicit CARC code mention is a strong signal
            carc = re.search(r"CARC\s*(\d+)", s.title)
            if carc and re.search(rf"\b(?:carc|code)\s*:?\s*{carc.group(1)}\b", query, re.I):
                score += 10
            scored.append((score, s))
        scored.sort(key=lambda x: -x[0])
        return [{"sop_id": s.sop_id, "title": s.title, "score": round(sc, 3), "category": s.category,
                 "action": s.action,
                 "text": s.snippet()} for sc, s in scored[:k] if sc > 0]
