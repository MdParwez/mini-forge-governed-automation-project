"""Local dashboard + API (bonus).

    uvicorn api:app --port 8765          ->  open http://localhost:8765

Dashboard (/) shows the latest run: KPIs from the evaluation, every letter, and for each
letter the raw text next to what the model actually saw, the audit trail and the outbox
work items. It can start a full batch run and accept letter uploads.

API:
    POST /letters               upload a .txt letter -> {"correlation_id": ...} (processed in background)
    GET  /letters/{correlation_id}
    POST /api/run               start a full batch over documents/
    GET  /api/run/status
    GET  /api/summary           latest results + evaluation
    GET  /api/trace/{document_id}
    GET  /health
"""
from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path

from fastapi import BackgroundTasks, FastAPI, HTTPException, UploadFile
from fastapi.responses import FileResponse

from miniforge.audit import audit, new_id
from miniforge.config import get_settings
from miniforge.pipeline import Runner

ROOT = Path(__file__).resolve().parent
app = FastAPI(title="Mini-Forge", description="PHI-safe denial triage - dashboard and upload API.")
_lock = threading.Lock()
_runner: Runner | None = None
_status: dict[str, dict] = {}
_batch: dict = {"state": "idle"}


def runner() -> Runner:
    global _runner
    if _runner is None:
        _runner = Runner(agent_name="denial_triage", run_id=new_id("api"))
    return _runner


def _jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()]


# ------------------------------------------------------------------ uploads
def _process(path: Path, document_id: str, correlation_id: str) -> None:
    _status[correlation_id]["status"] = "processing"
    with _lock:  # one letter at a time keeps the audit ordering clean
        try:
            r = runner().process(path, document_id=document_id, correlation_id=correlation_id)
        except Exception as e:  # never leave an upload stuck in "processing"
            _status[correlation_id].update(status="error", error=type(e).__name__)
            return
        finally:
            path.unlink(missing_ok=True)  # do not keep raw PHI on disk once tokenized
    # results contain no raw PHI (categories, actions, tokens, outbox paths only)
    _status[correlation_id] = {"status": "done", "correlation_id": r.correlation_id, "document_id": r.document_id,
                               "category": r.category, "action": r.action, "human_review": r.human_review,
                               "queue": r.queue, "tool_calls": r.tool_calls, "policy_denials": r.policy_denials,
                               "fail_closed": r.fail_closed, "fail_closed_reasons": r.fail_closed_reasons,
                               "outbox_files": r.outbox_files, "steps": r.steps}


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


@app.get("/api/uploads")
def uploads():
    return list(reversed(list(_status.values())))[:20]


# ------------------------------------------------------------------ batch run
def _run_batch() -> None:
    from evaluate import evaluate, write_reports
    s = get_settings()
    files = sorted((ROOT / "documents").glob("*.txt"))
    try:
        with _lock:
            r = Runner(agent_name="denial_triage")
            _batch.update(state="running", run_id=r.run_id, total=len(files), done=0, current=None,
                          started=time.time())
            audit("run_started", None, r.run_id, None, agent=r.agent.name, provider=s.llm_provider,
                  model=s.llm_model, policy_engine=r.policy.name, documents=len(files), source="dashboard")
            results = []
            for f in files:
                _batch["current"] = f.stem
                results.append(r.process(f))
                _batch["done"] = len(results)
            r.write_results(results, "documents/")
            audit("run_finished", None, r.run_id, None, documents=len(results),
                  tokens=sum(x.input_tokens + x.output_tokens for x in results),
                  cost_usd=sum(x.cost_usd for x in results),
                  policy_denials=sum(x.policy_denials for x in results))
        write_reports(evaluate(s.results_dir / "latest.json", ROOT / "labels.json"))
        _batch.update(state="done", current=None, seconds=round(time.time() - _batch["started"], 1))
    except Exception as e:
        _batch.update(state="error", error=f"{type(e).__name__}: {e}"[:300])


@app.post("/api/run")
def start_run():
    if _batch.get("state") == "running":
        raise HTTPException(409, "a run is already in progress")
    _batch.clear()
    _batch.update(state="starting")
    threading.Thread(target=_run_batch, daemon=True).start()
    return {"ok": True}


@app.get("/api/run/status")
def run_status():
    return _batch


# ------------------------------------------------------------------ read models
@app.get("/api/summary")
def summary():
    s = get_settings()
    latest = s.results_dir / "latest.json"
    if not latest.exists():
        return {"run": None, "eval": None, "settings": health()}
    run = json.loads(latest.read_text(encoding="utf-8"))
    ev_path = ROOT / "reports" / "eval_latest.json"
    ev = json.loads(ev_path.read_text(encoding="utf-8")) if ev_path.exists() else None
    if ev and ev.get("run_id") != run["run_id"]:
        from evaluate import evaluate, write_reports
        ev = evaluate(latest, ROOT / "labels.json")
        write_reports(ev)
    return {"run": run, "eval": ev, "settings": health()}


@app.get("/api/trace/{document_id}")
def trace(document_id: str):
    s = get_settings()
    latest = s.results_dir / "latest.json"
    if not latest.exists():
        raise HTTPException(404, "no run yet")
    run = json.loads(latest.read_text(encoding="utf-8"))
    res = next((r for r in run["results"] if r["document_id"] == document_id), None)
    if not res:
        raise HTTPException(404, "letter not in latest run")
    corr = res["correlation_id"]
    model_calls = [m for m in _jsonl(s.model_requests_path) if m.get("correlation_id") == corr]
    model_input = None
    if model_calls:
        model_input = next(m["content"] for m in model_calls[0]["request"]["messages"] if m["role"] == "user")
    events = [{k: v for k, v in e.items() if k not in ("run_id", "correlation_id", "document_id")}
              for e in _jsonl(s.audit_path) if e.get("correlation_id") == corr]
    outbox = []
    for rel in res["outbox_files"]:
        p = Path(rel) if Path(rel).is_absolute() else ROOT / rel
        if p.exists():
            outbox.append(json.loads(p.read_text(encoding="utf-8")))
    raw_path = ROOT / "documents" / f"{document_id}.txt"
    return {
        "result": res, "correlation_id": corr,
        "raw_letter": raw_path.read_text(encoding="utf-8") if raw_path.exists() else None,
        "model_input": model_input,
        "model_steps": [{"step": m["step"], "content": m["response"]["content"],
                         "tool_calls": m["response"]["tool_calls"], "input_tokens": m["input_tokens"],
                         "output_tokens": m["output_tokens"], "latency_ms": m["latency_ms"]} for m in model_calls],
        "audit": events, "outbox": outbox,
    }


@app.get("/health")
def health():
    s = get_settings()
    return {"ok": True, "provider": s.llm_provider, "model": s.llm_model, "policy_engine": s.policy_engine}


@app.get("/")
def dashboard():
    return FileResponse(ROOT / "web" / "index.html")
