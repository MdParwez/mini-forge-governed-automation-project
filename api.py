"""Optional FastAPI endpoint (bonus).

    uvicorn api:app --port 8000
    curl -F "file=@documents/DOC-004.txt" http://localhost:8000/letters
    curl http://localhost:8000/letters/<correlation_id>

Upload a letter -> get its correlation ID immediately; processing runs in the
background through exactly the same pipeline as the batch runner.
"""
from __future__ import annotations

import re
import threading
from pathlib import Path

from fastapi import BackgroundTasks, FastAPI, HTTPException, UploadFile

from miniforge.audit import new_id
from miniforge.config import get_settings
from miniforge.pipeline import Runner

app = FastAPI(title="Mini-Forge", description="PHI-safe denial triage - upload a letter, get a correlation ID.")
_lock = threading.Lock()
_runner: Runner | None = None
_status: dict[str, dict] = {}


def runner() -> Runner:
    global _runner
    if _runner is None:
        _runner = Runner(agent_name="denial_triage", run_id=new_id("api"))
    return _runner


def _process(path: Path, document_id: str, correlation_id: str) -> None:
    _status[correlation_id]["status"] = "processing"
    with _lock:  # one letter at a time keeps the demo simple and the audit ordering clean
        try:
            r = runner().process(path, document_id=document_id, correlation_id=correlation_id)
        finally:
            path.unlink(missing_ok=True)  # do not keep raw PHI on disk once tokenized
    # results contain no raw PHI (categories, actions, tokens, outbox paths only)
    _status[correlation_id] = {"status": "done", "correlation_id": r.correlation_id, "document_id": r.document_id,
                       "category": r.category, "action": r.action, "human_review": r.human_review,
                       "queue": r.queue, "tool_calls": r.tool_calls, "policy_denials": r.policy_denials,
                       "fail_closed": r.fail_closed, "outbox_files": r.outbox_files}


@app.post("/letters")
async def upload_letter(file: UploadFile, background: BackgroundTasks):
    data = await file.read()
    if len(data) > 200_000:
        raise HTTPException(413, "letter too large")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise HTTPException(415, "plain-text letters only")
    document_id = re.sub(r"[^A-Za-z0-9_-]", "_", Path(file.filename or "upload").stem)[:40] or "upload"
    inbox = get_settings().data_dir / "inbox"
    inbox.mkdir(parents=True, exist_ok=True)
    correlation_id = new_id("corr")
    path = inbox / f"{correlation_id}.txt"
    path.write_text(text, encoding="utf-8")
    _status[correlation_id] = {"status": "queued", "correlation_id": correlation_id, "document_id": document_id}
    background.add_task(_process, path, document_id, correlation_id)
    return {"correlation_id": correlation_id, "status_url": f"/letters/{correlation_id}"}


@app.get("/letters/{key}")
def letter_status(key: str):
    if key not in _status:
        raise HTTPException(404, "unknown correlation id")
    return _status[key]


@app.get("/health")
def health():
    s = get_settings()
    return {"ok": True, "provider": s.llm_provider, "model": s.llm_model, "policy_engine": s.policy_engine}
