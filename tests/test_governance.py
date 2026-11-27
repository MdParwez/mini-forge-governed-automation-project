"""Governance: config fingerprint, signed work items, human review queue, policy simulator."""
import json
from pathlib import Path

from fastapi.testclient import TestClient

import api
import miniforge.agent as agent_mod
from miniforge.config import get_settings
from miniforge.governance import diff, manifest, sign_work_item, verify_work_item
from miniforge.pipeline import Runner

ROOT = Path(__file__).resolve().parent.parent
VIEW = {"Authorization": "Bearer test-viewer-token"}
OPER = {"Authorization": "Bearer test-operator-token"}


def test_manifest_is_stable_and_detects_a_changed_component(monkeypatch):
    a, b = manifest(), manifest()
    assert a["version"] == b["version"] and "config/policies.yaml" in a["components"]
    monkeypatch.setattr(agent_mod, "SYSTEM_PROMPT", agent_mod.SYSTEM_PROMPT + " (edited)")
    c = manifest()
    assert c["version"] != a["version"] and diff(a, c) == ["agent system prompt"]


def test_work_item_signature_detects_any_edit():
    rec = sign_work_item({"queue": "Appeals", "identifiers": {"claim_number": "TEST-CLM-1"}})
    assert verify_work_item(rec)
    rec["identifiers"]["claim_number"] = "TEST-CLM-2"
    assert not verify_work_item(rec)
    assert not verify_work_item({"queue": "Appeals"})  # unsigned


def _flag_two_letters():
    r = Runner()
    r.write_results([r.process(ROOT / "documents" / f"{d}.txt") for d in ("DOC-005", "DOC-011")], "documents/")
    return {i["document_id"]: i["correlation_id"] for i in TestClient(api.app).get("/api/reviews", headers=VIEW).json()}


def test_review_queue_lists_flagged_letters_and_screens_notes_for_phi():
    cid = _flag_two_letters()
    c = TestClient(api.app)
    assert set(cid) >= {"DOC-005", "DOC-011"}
    bad = c.post(f"/api/reviews/{cid['DOC-011']}", headers=OPER, json={"action": "correct_and_resubmit", "note": "Called Test Patient Kilo"})
    assert bad.status_code == 422 and "identifiers" in bad.json()["detail"]
    assert c.post(f"/api/reviews/{cid['DOC-011']}", headers=OPER, json={"action": "correct_and_resubmit", "note": "seen 2026-10-01"}).status_code == 422
    assert c.post(f"/api/reviews/{cid['DOC-011']}", headers=OPER, json={"action": "write_off", "note": "please"}).status_code == 422
    assert c.post(f"/api/reviews/{cid['DOC-011']}", headers=VIEW, json={"action": "correct_and_resubmit", "note": "ok now"}).status_code == 403


def test_human_decision_goes_through_policy_and_scoped_release():
    cid = _flag_two_letters()
    c = TestClient(api.app)
    r = c.post(f"/api/reviews/{cid['DOC-005']}", headers=OPER, json={"action": "appeal_with_records", "note": "Specialist appeals with inpatient records."})
    assert r.status_code == 200 and r.json()["queue"] == "Appeals" and r.json()["agreed_with_agent"]
    assert c.post(f"/api/reviews/{cid['DOC-005']}", headers=OPER, json={"action": "appeal_with_records", "note": "twice"}).status_code == 409
    items = c.get(f"/api/trace/{cid['DOC-005']}", headers=VIEW).json()["outbox"]
    human = [o for o in items if o["issued_by"] == "human"][0]
    assert human["signature_valid"] and set(human["identifiers"]) == {"claim_number", "date_of_service"}  # never the name
    log = get_settings().audit_path.read_text(encoding="utf-8")
    assert "human_review_decision" in log


def test_policy_simulator_matches_both_engines():
    c = TestClient(api.app)
    big = c.post("/api/policy/simulate", headers=VIEW, json={"tool": "draft_appeal", "category": "medical_necessity", "billed_amount": 12800}).json()
    assert big["yaml"]["allowed"] is False and big["cedar"]["allowed"] is False
    ok = c.post("/api/policy/simulate", headers=VIEW, json={"tool": "draft_appeal", "category": "medical_necessity", "billed_amount": 900}).json()
    assert ok["yaml"]["allowed"] and ok["cedar"]["allowed"] and "patient_name" in ok["yaml"]["release"]
    lie = c.post("/api/policy/simulate", headers=VIEW, json={"tool": "draft_appeal", "category": "medical_necessity", "billed_amount": 640, "carc": "29"}).json()
    assert lie["yaml"]["allowed"] is False and "guard" in lie["yaml"]["reason"]


def test_governance_endpoint_reports_no_drift_after_a_run():
    _flag_two_letters()
    g = TestClient(api.app).get("/api/governance", headers=VIEW).json()
    assert g["latest_run"]["version"] == g["current"]["version"] and g["drift"] == []
