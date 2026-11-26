"""PHI detection, tokenization and the fail-closed residual check.

Pipeline for one letter (all local, nothing leaves the machine):

  1. Labelled fields      "Patient: ...", "Member ID: ...", "Date of service: ..."
  2. Propagation          every labelled value (and its variants: other date formats,
                          "Last, First", upper case, ...) is replaced wherever it appears,
                          including inside sentences ("...that Test Patient Lima, born ...").
  3. Pattern detectors    dates, SSNs, phone numbers, e-mails, ID-like strings, and names
                          that follow cue words (Mr./Ms./Dear/patient/member ...).
  4. NER (optional)       Microsoft Presidio PERSON entities, if installed.
  5. Residual check       independent second pass over the *tokenized* text. If anything
                          still looks like PHI - or if we could not even find the patient's
                          name, so we cannot prove it is gone - the letter FAILS CLOSED:
                          it is never sent to the model and is flagged for human review.

Tokens look like [PATIENT_NAME_3fa9c1]. The token -> value mapping goes to the vault.
"""
from __future__ import annotations

import difflib
import re
from dataclasses import dataclass, field
from datetime import datetime

from .config import get_settings

TOKEN_RE = re.compile(r"\[[A-Z_]+_[0-9a-f]{6}\]")

# ---------------------------------------------------------------- labels
LABELS: dict[str, str] = {
    "patient_name": r"patient(?:'s)?(?:\s+name)?|member\s+name|subscriber(?:\s+name)?|insured(?:\s+name)?"
                    r"|beneficiary|enrollee|name",
    "date_of_birth": r"date\s+of\s+birth|d\.?o\.?b\.?|birth\s*date|born",
    "member_id": r"member\s*(?:id|no\.?|number|#)|subscriber\s*(?:id|no\.?|number)|policy\s*(?:id|no\.?|number)"
                 r"|insurance\s*id|health\s*plan\s*id|medicaid\s*id|medicare\s*(?:id|number)",
    "claim_number": r"claim\s*(?:number|no\.?|#|id)|icn|dcn|reference\s*(?:number|no\.?)",
    "date_of_service": r"date\s*of\s*service|d\.?o\.?s\.?|service\s*date|admission\s*date|discharge\s*date",
    "account_number": r"(?:patient\s+)?account\s*(?:number|no\.?|#)",
    "mrn": r"mrn|medical\s+record\s*(?:number|no\.?|#)",
    "ssn": r"ssn|social\s+security(?:\s+number)?",
    "phone": r"phone|telephone|tel\.?|fax|mobile",
    "email": r"e-?mail",
    "address": r"address|street|addr\.?",
}
LABEL_LINE_RE = re.compile(
    r"^[ \t]*(?P<label>" + "|".join(f"(?:{p})" for p in LABELS.values()) + r")[ \t]*[:#][ \t]*(?P<value>.+?)[ \t]*$",
    re.IGNORECASE | re.MULTILINE,
)
# Fields whose labelled value we must find, otherwise we cannot prove PHI is gone.
REQUIRED_FIELDS = ("patient_name",)

# ---------------------------------------------------------------- generic patterns
MONTHS = ("january|february|march|april|may|june|july|august|september|october|november|december"
          "|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec")
DATE_PATTERNS = [
    r"\b\d{4}-\d{1,2}-\d{1,2}\b",                         # 2026-08-14
    r"\b\d{1,2}/\d{1,2}/\d{2,4}\b",                       # 08/14/2026
    r"\b\d{1,2}-\d{1,2}-\d{4}\b",                         # 08-14-2026
    rf"\b(?:{MONTHS})\.?\s+\d{{1,2}}(?:st|nd|rd|th)?,?\s+\d{{4}}\b",  # August 14, 2026
    rf"\b\d{{1,2}}(?:st|nd|rd|th)?\s+(?:{MONTHS})\.?,?\s+\d{{4}}\b",  # 14 August 2026
]
DATE_RE = re.compile("|".join(DATE_PATTERNS), re.IGNORECASE)
SSN_RE = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
PHONE_RE = re.compile(r"(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b")
EMAIL_RE = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")
# ID-like: letters/digits joined by dashes and containing at least 3 digits, e.g. TEST-MBR-0001, AB12345678
ID_RE = re.compile(r"\b(?=[A-Z0-9-]*\d[A-Z0-9-]*\d[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)+\b|\b[A-Z]{1,4}\d{6,}\b")
LONG_DIGITS_RE = re.compile(r"(?<![\d$.,])\d{6,}(?![\d.,])")
# Non-PHI identifiers that look like IDs but are safe (SOP references, CPT/CARC style codes).
SAFE_ID_RE = re.compile(r"^(?:SOP-\d+|CARC-?\d+|RARC-?\w+|CPT-?\d+)$", re.IGNORECASE)
NAME_WORD = r"[A-Z][a-zA-Z'\-]+"
CUE_NAME_RE = re.compile(
    rf"\b(?:Mr|Mrs|Ms|Miss|Mx|Dr)\.?\s+(?P<n1>{NAME_WORD}(?:\s+{NAME_WORD}){{0,2}})"
    rf"|\b(?:Dear|Re:|patient|member|beneficiary|insured|subscriber|enrollee)\s+(?P<n2>{NAME_WORD}(?:\s+{NAME_WORD}){{1,3}})"
)
# words that, if captured after a cue, mean it is not a person name
NAME_PART_STOPWORDS = {"test", "patient", "member", "claim", "date", "service", "the", "and", "for", "von", "van",
                       "der", "del", "mr", "mrs", "ms", "dr", "jr", "sr", "ii", "iii"}
NAME_STOPWORDS = {"Services", "Provider", "Department", "Claims", "Plan", "Health", "Care", "Program",
                  "Medicaid", "Medicare", "Advantage", "Team", "Unit", "The", "This", "Your", "Our"}


@dataclass
class TokenizeResult:
    tokenized_text: str
    tokens: list[dict] = field(default_factory=list)          # [{token, field, source}] - no values
    values: dict[str, str] = field(default_factory=dict)      # token -> raw value (in memory only)
    fail_closed: bool = False
    reasons: list[str] = field(default_factory=list)
    detectors: list[str] = field(default_factory=list)

    def counts(self) -> dict[str, int]:
        c: dict[str, int] = {}
        for t in self.tokens:
            c[t["field"]] = c.get(t["field"], 0) + 1
        return c


# ---------------------------------------------------------------- helpers
def _label_to_field(label: str) -> str:
    for fld, pat in LABELS.items():
        if re.fullmatch(pat, label.strip(), re.IGNORECASE):
            return fld
    return "identifier"


def _date_variants(value: str) -> list[str]:
    """2026-08-14 -> ['2026-08-14', '08/14/2026', '8/14/2026', 'August 14, 2026', ...]"""
    dt = None
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m-%d-%Y", "%B %d, %Y", "%b %d, %Y", "%d %B %Y", "%m/%d/%y"):
        try:
            dt = datetime.strptime(value.strip(), fmt)
            break
        except ValueError:
            continue
    if not dt:
        return [value]
    return list(dict.fromkeys([
        value, dt.strftime("%Y-%m-%d"), dt.strftime("%m/%d/%Y"), f"{dt.month}/{dt.day}/{dt.year}",
        dt.strftime("%m-%d-%Y"), dt.strftime("%B %d, %Y"), f"{dt:%B} {dt.day}, {dt.year}",
        f"{dt:%b} {dt.day}, {dt.year}", f"{dt.day} {dt:%B} {dt.year}", dt.strftime("%Y%m%d"),
    ]))


def _name_variants(name: str) -> list[str]:
    parts = name.split()
    out = [name]
    if len(parts) >= 2:
        out.append(f"{parts[-1]}, {' '.join(parts[:-1])}")       # Last, First Middle
        out.append(f"{parts[0]} {parts[-1]}")                     # First Last
        for title in ("Mr.", "Mrs.", "Ms.", "Dr.", "Mr", "Mrs", "Ms", "Dr"):
            out.append(f"{title} {parts[-1]}")                   # Ms. Last
    return list(dict.fromkeys(out))


def _alnum(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


class _Presidio:
    """Lazy wrapper so Presidio stays optional."""
    _engine = None
    _tried = False

    @classmethod
    def engine(cls):
        if cls._tried:
            return cls._engine
        cls._tried = True
        mode = get_settings().phi_ner
        if mode in ("none", "off", "false"):
            return None
        try:
            from presidio_analyzer import AnalyzerEngine
            from presidio_analyzer.nlp_engine import NlpEngineProvider
            provider = NlpEngineProvider(nlp_configuration={
                "nlp_engine_name": "spacy",
                "models": [{"lang_code": "en", "model_name": "en_core_web_sm"}],
            })
            cls._engine = AnalyzerEngine(nlp_engine=provider.create_engine(), supported_languages=["en"])
        except Exception:  # not installed / model missing -> run without NER
            if mode == "presidio":
                raise
            cls._engine = None
        return cls._engine


# ---------------------------------------------------------------- main API
class PhiTokenizer:
    def __init__(self, vault=None):
        self.vault = vault

    def tokenize(self, text: str, correlation_id: str = "", document_id: str = "") -> TokenizeResult:
        res = TokenizeResult(tokenized_text=text)
        value_to_token: dict[tuple[str, str], str] = {}

        def token_for(fld: str, value: str, source: str) -> str:
            key = (fld, value.lower())
            if key in value_to_token:
                return value_to_token[key]
            tok = self.vault.new_token(fld) if self.vault else f"[{fld.upper()}_{len(value_to_token):06x}]"
            value_to_token[key] = tok
            res.values[tok] = value
            res.tokens.append({"token": tok, "field": fld, "source": source})
            if self.vault:
                self.vault.store(tok, correlation_id, document_id, fld, value)
            return tok

        # ---- 1. labelled fields
        labelled: list[tuple[str, str]] = []
        for m in LABEL_LINE_RE.finditer(text):
            fld = _label_to_field(m.group("label"))
            value = m.group("value").strip()
            if value and not TOKEN_RE.fullmatch(value):
                labelled.append((fld, value))
        res.detectors.append("labelled_fields")

        # ---- 2. propagate every labelled value (and variants) through the whole text
        replacements: list[tuple[str, str]] = []  # (variant, token)
        for fld, value in labelled:
            tok = token_for(fld, value, "label")
            variants = _date_variants(value) if fld in ("date_of_birth", "date_of_service") else (
                _name_variants(value) if fld == "patient_name" else [value])
            replacements += [(v, tok) for v in variants]
        out = text
        for variant, tok in sorted(replacements, key=lambda x: -len(x[0])):
            out = re.sub(re.escape(variant), tok, out, flags=re.IGNORECASE)
        # a first or last name on its own ("Coverage for Oscar ended..."): capitalised, whole word,
        # skipping generic words that also appear in test names / labels ("Test", "Patient").
        for fld, value in labelled:
            if fld != "patient_name":
                continue
            tok = token_for(fld, value, "label")
            for part in value.split():
                part = part.strip(".,")
                if len(part) >= 3 and part[0].isupper() and part.lower() not in NAME_PART_STOPWORDS:
                    out = re.sub(rf"(?<![\w\[]){re.escape(part)}(?!\w)", tok, out)
        res.detectors.append("propagation")

        # ---- 3. pattern detectors on whatever is left
        def sub_pattern(regex: re.Pattern, fld: str, source: str, group: str | int = 0, check=None):
            nonlocal out

            spans = [(t.start(), t.end()) for t in TOKEN_RE.finditer(out)]

            def _repl(m: re.Match) -> str:
                val = m.group(group) if group else m.group(0)
                if val is None or TOKEN_RE.search(val) or (check and not check(val)):
                    return m.group(0)
                if any(a < m.end() and m.start() < b for a, b in spans):
                    return m.group(0)  # never match inside an existing token
                tok = token_for(fld, val, source)
                return m.group(0).replace(val, tok)
            out = regex.sub(_repl, out)

        sub_pattern(EMAIL_RE, "email", "pattern")
        sub_pattern(SSN_RE, "ssn", "pattern")
        sub_pattern(PHONE_RE, "phone", "pattern")
        sub_pattern(DATE_RE, "date", "pattern")
        sub_pattern(ID_RE, "identifier", "pattern", check=lambda v: not SAFE_ID_RE.match(v))
        sub_pattern(LONG_DIGITS_RE, "identifier", "pattern")

        def _is_name(v: str) -> bool:
            return not any(w in NAME_STOPWORDS for w in v.split())
        sub_pattern(CUE_NAME_RE, "person_name", "cue_word", group="n1", check=_is_name)
        sub_pattern(CUE_NAME_RE, "person_name", "cue_word", group="n2", check=_is_name)
        res.detectors.append("patterns")

        # ---- 4. optional NER (Presidio)
        engine = _Presidio.engine()
        if engine is not None:
            res.detectors.append("presidio")
            spans = [(t.start(), t.end()) for t in TOKEN_RE.finditer(out)]
            for r in sorted(engine.analyze(text=out, language="en", entities=["PERSON"]),
                            key=lambda r: -r.start):
                span = out[r.start:r.end]
                if any(a < r.end and r.start < b for a, b in spans):
                    continue
                if r.score < 0.6 or not _is_name(span) or len(span) < 3:
                    continue
                if not re.search(r"[A-Z]", span):
                    continue
                tok = token_for("person_name", span, "presidio")
                out = out[:r.start] + tok + out[r.end:]

        res.tokenized_text = out

        # ---- 5. residual check -> fail closed
        res.reasons = residual_check(out, labelled, list(res.values.values()))
        res.fail_closed = bool(res.reasons)
        return res


def residual_check(tokenized: str, labelled: list[tuple[str, str]], raw_values: list[str]) -> list[str]:
    """Independent second pass. Returns reasons why PHI may still be present (empty = safe)."""
    reasons: list[str] = []
    found_fields = {f for f, _ in labelled}
    for req in REQUIRED_FIELDS:
        if req not in found_fields:
            reasons.append(f"could not locate required field '{req}' - cannot prove it was removed")

    low = TOKEN_RE.sub(" ", tokenized).lower()
    norm = _alnum(low)
    for v in raw_values:
        if v.lower() in low:
            reasons.append("a known PHI value is still present verbatim")
        elif len(_alnum(v)) >= 6 and _alnum(v) in norm:
            reasons.append("a known PHI value is present with different punctuation/spacing")

    # labelled PHI lines must contain only tokens after tokenization
    for m in LABEL_LINE_RE.finditer(tokenized):
        leftover = TOKEN_RE.sub("", m.group("value")).strip(" ,.;")
        if leftover:
            reasons.append(f"labelled field '{_label_to_field(m.group('label'))}' still has untokenized text")

    stripped = TOKEN_RE.sub(" ", tokenized)
    for name, rx in (("date", DATE_RE), ("ssn", SSN_RE), ("phone", PHONE_RE), ("email", EMAIL_RE),
                     ("long digit run", LONG_DIGITS_RE)):
        if rx.search(stripped):
            reasons.append(f"untokenized {name} pattern found")
    for m in ID_RE.finditer(stripped):
        if not SAFE_ID_RE.match(m.group(0)):
            reasons.append("untokenized identifier pattern found")
            break

    # fuzzy: OCR-garbled copies of names / IDs (e.g. 'T3st Pat1ent Alpha')
    words = [w for w in re.split(r"\s+", stripped) if w]
    for fld, value in labelled:
        if fld not in ("patient_name", "member_id", "claim_number"):
            continue
        n = len(value.split())
        target = value.lower()
        for i in range(0, max(0, len(words) - n + 1)):
            window = " ".join(words[i:i + n]).lower().strip(".,;:")
            if len(window) >= 6 and difflib.SequenceMatcher(None, window, target).ratio() >= 0.8:
                reasons.append(f"near-match of {fld} found (possible garbled PHI)")
                break
    return list(dict.fromkeys(reasons))


def find_tokens(text: str) -> list[str]:
    return TOKEN_RE.findall(text or "")
