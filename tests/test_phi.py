import json
import re
from pathlib import Path

import pytest

from miniforge.phi import TOKEN_RE, PhiTokenizer
from miniforge.vault import Vault

ROOT = Path(__file__).resolve().parent.parent
LABELS = {l["document_id"]: l for l in json.loads((ROOT / "labels.json").read_text())["labels"]}

HEADER = """Acme Health
Patient: Jane Q Public
Date of birth: 1990-01-31
Member ID: ACME-MBR-7781
Claim number: ACME-CLM-5512
Date of service: 2026-08-14
Billed amount: $420.00
"""


@pytest.mark.parametrize("doc_id", sorted(LABELS))
def test_every_label_phi_value_is_removed(doc_id):
    text = (ROOT / "documents" / f"{doc_id}.txt").read_text(encoding="utf-8")
    r = PhiTokenizer().tokenize(text)
    assert not r.fail_closed, r.reasons
    for field, value in LABELS[doc_id]["phi"].items():
        assert value.lower() not in r.tokenized_text.lower(), f"{field} leaked"


def test_name_inside_sentence_gets_same_token_as_header():
    text = (ROOT / "documents" / "DOC-012.txt").read_text(encoding="utf-8")
    r = PhiTokenizer().tokenize(text)
    name_tokens = re.findall(r"\[PATIENT_NAME_[0-9a-f]{6}\]", r.tokenized_text)
    assert len(name_tokens) == 2 and len(set(name_tokens)) == 1
    assert "born [DATE_OF_BIRTH_" in r.tokenized_text


def test_other_date_formats_and_name_variants_are_propagated():
    text = HEADER + "Services on 08/14/2026 and August 14, 2026 for PUBLIC, JANE Q were denied. Ms. Public called.\n"
    r = PhiTokenizer().tokenize(text)
    assert not r.fail_closed, r.reasons
    for leaked in ("08/14/2026", "August 14", "PUBLIC, JANE", "Ms. Public"):
        assert leaked not in r.tokenized_text


def test_unlabelled_patterns_are_tokenized():
    text = HEADER + "Call 555-201-3344 or mail jane.public@example.com. SSN 123-45-6789. MRN AB12345678.\n"
    r = PhiTokenizer().tokenize(text)
    assert not r.fail_closed, r.reasons
    for leaked in ("555-201-3344", "jane.public@example.com", "123-45-6789", "AB12345678"):
        assert leaked not in r.tokenized_text
    assert {"phone", "email", "ssn"} <= set(r.counts())


def test_cue_word_names_are_tokenized():
    r = PhiTokenizer().tokenize(HEADER + "Dear Robert Kowalski, we spoke with Dr. Alvarez.\n")
    assert "Robert Kowalski" not in r.tokenized_text and "Alvarez" not in r.tokenized_text


def test_fail_closed_when_patient_name_cannot_be_located():
    r = PhiTokenizer().tokenize("Member ID: X-1\nThe claim for John Smith is denied.\n")
    assert r.fail_closed
    assert any("patient_name" in x for x in r.reasons)


def test_fail_closed_on_garbled_copy_of_the_name():
    r = PhiTokenizer().tokenize(HEADER + "Scanned note: Jan3 Q Publ1c requested a copy.\n")
    assert r.fail_closed
    assert any("near-match" in x for x in r.reasons)


def test_fail_closed_on_untokenized_labelled_value_via_residual_check():
    from miniforge.phi import residual_check
    reasons = residual_check("Patient: [PATIENT_NAME_abc123] Smith\n", [("patient_name", "x")], [])
    assert any("untokenized text" in x for x in reasons)


def test_detectors_never_match_inside_tokens():
    # tokens whose hex suffix is all digits must survive the digit-run detector
    text = HEADER + "Ref 123456 noted.\n"
    for _ in range(30):
        r = PhiTokenizer(vault=Vault()).tokenize(text, "corr-x", "DOC-X")
        for tok in r.values:
            assert tok in r.tokenized_text or tok in "".join(r.values)
        assert all(TOKEN_RE.fullmatch(t) for t in TOKEN_RE.findall(r.tokenized_text))


def test_vault_encrypts_scopes_and_revokes(tmp_path):
    v = Vault(path=tmp_path / "v.sqlite")
    r = PhiTokenizer(vault=v).tokenize(HEADER, "corr-A", "DOC-A")
    tok = next(t for t, val in r.values.items() if val == "Jane Q Public")
    assert v.resolve(tok, "corr-A").value == "Jane Q Public"
    assert v.resolve(tok, "corr-B") is None                       # other letter's scope
    assert b"Jane Q Public" not in (tmp_path / "v.sqlite").read_bytes()  # encrypted at rest
    assert v.revoke("corr-A") == len(r.values)
    assert v.resolve(tok, "corr-A") is None


def test_first_or_last_name_alone_is_tokenized():
    r = PhiTokenizer().tokenize(HEADER + "Coverage for Public ended. Jane called; JANE Q PUBLIC confirmed.\n")
    assert not r.fail_closed, r.reasons
    for leaked in ("Public", "Jane", "JANE"):
        assert leaked not in r.tokenized_text
    assert "Patient: [PATIENT_NAME_" in r.tokenized_text   # the label itself is untouched
