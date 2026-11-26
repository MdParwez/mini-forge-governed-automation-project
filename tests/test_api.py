"""Dashboard/API routes, using the mock model and isolated folders."""
from pathlib import Path

from fastapi.testclient import TestClient

import api
from miniforge.pipeline import Runner

ROOT = Path(__file__).resolve().parent.parent


def test_dashboard_summary_trace_and_upload():
    r = Runner()
    r.write_results([r.process(ROOT / "documents" / "DOC-012.txt")], "documents/")
    c = TestClient(api.app)
    assert "Mini-Forge" in c.get("/").text
    s = c.get("/api/summary").json()
    assert s["run"]["results"][0]["document_id"] == "DOC-012"
    t = c.get("/api/trace/DOC-012").json()
    assert "Test Patient Lima" not in t["model_input"] and "[PATIENT_NAME_" in t["model_input"]
    assert t["outbox"][0]["identifiers"].keys() == {"claim_number", "date_of_service"}
    up = c.post("/letters", files={"file": ("DOC-001.txt", (ROOT / "documents" / "DOC-001.txt").read_bytes())}).json()
    assert c.get(up["status_url"]).json()["status"] == "done"
