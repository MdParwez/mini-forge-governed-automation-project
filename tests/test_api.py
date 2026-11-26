"""Dashboard/API routes, using the mock model and isolated folders."""
from pathlib import Path

from fastapi.testclient import TestClient

import api
from miniforge.pipeline import Runner

ROOT = Path(__file__).resolve().parent.parent
VIEW = {"Authorization": "Bearer test-viewer-token"}
OPER = {"Authorization": "Bearer test-operator-token"}


def test_dashboard_summary_trace_and_upload():
    r = Runner()
    r.write_results([r.process(ROOT / "documents" / "DOC-012.txt")], "documents/")
    c = TestClient(api.app)
    assert "Mini-Forge" in c.get("/").text                       # the app shell itself is public
    s = c.get("/api/summary", headers=VIEW).json()
    assert s["run"]["results"][0]["document_id"] == "DOC-012"
    t = c.get("/api/trace/DOC-012", headers=VIEW).json()
    assert "Test Patient Lima" not in t["model_input"] and "[PATIENT_NAME_" in t["model_input"]
    assert t["outbox"][0]["identifiers"].keys() == {"claim_number", "date_of_service"}
    up = c.post("/letters", headers=OPER, files={"file": ("DOC-001.txt", (ROOT / "documents" / "DOC-001.txt").read_bytes())}).json()
    assert c.get(up["status_url"], headers=VIEW).json()["status"] == "done"
