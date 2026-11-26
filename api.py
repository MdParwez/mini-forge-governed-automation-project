"""Local dashboard + API.

    uvicorn api:app --port 8765          ->  open http://localhost:8765

The React dashboard (frontend/, built into web/dist/) explains the pipeline, shows the
latest run's scorecard and every letter, and lets you inspect one letter end to end:
raw text vs. what the model saw, the agent's steps, policy decisions, released fields,
the audit trail and the outbox items. It can start a batch, take uploads, run the
red-team checks and revoke consent.

API:
    POST /letters                         upload a .txt letter -> {"correlation_id": ...}
    GET  /letters/{correlation_id}        status / outcome of an upload
    GET  /api/uploads
    POST /api/run                         start a full batch over documents/
    GET  /api/run/status
    GET  /api/summary                     latest results + evaluation
    GET  /api/trace/{document_id | correlation_id}
    GET  /api/config                      agent catalogue, policy, SOP library
    GET  /api/audit?run_id=               audit entries of a run (default: latest)
    POST /api/redteam                     run the 10 red-team checks (mock model, isolated folder)
    POST /api/revoke/{correlation_id}     consent revocation
    GET  /api/whoami | /api/audit/verify
    GET  /health                          public liveness check

Every route except / , /assets and /health needs a bearer token (Authorization: Bearer <token>):
viewer for reads, operator for POSTs. See miniforge/access.py.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from dataclasses import asdict
from pathlib import Path

from contextlib import asynccontextmanager

from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from miniforge.access import hardening_middleware, require, startup_banner
from miniforge.audit import audit, new_id, verify_chain
from miniforge.config import get_settings, load_agents_config, load_policies_config, load_pricing
from miniforge.phi import PhiTokenizer
from miniforge.pipeline import Runner
from miniforge.sop_index import SopIndex
from miniforge.vault import Vault

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "web" / "dist"
@asynccontextmanager
async def _lifespan(_app):
    print(startup_banner(), flush=True)  # where to sign in, and with which token
    yield


app = FastAPI(title="Mini-Forge", description="PHI-safe denial triage - dashboard and upload API.", lifespan=_lifespan)
app.middleware("http")(hardening_middleware)
VIEWER, OPERATOR = Depends(require("viewer")), Depends(require("operator"))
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


def _public(u: dict) -> dict:
    return {k: v for k, v in u.items() if k != "full"}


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
                               "outbox_files": r.outbox_files, "steps": r.steps, "full": asdict(r)}


@app.post("/letters")
async def upload_letter(file: UploadFile, background: BackgroundTasks, role: str = OPERATOR):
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
def letter_status(key: str, role: str = VIEWER):
    if key not in _status:
        raise HTTPException(404, "unknown correlation id")
    return _public(_status[key])


@app.get("/api/uploads")
def uploads(role: str = VIEWER):
    return [_public(u) for u in reversed(list(_status.values()))][:20]


# ------------------------------------------------------------------ batch run
def _run_batch() -> None:
    from evaluate import evaluate, write_reports
    s = get_settings()
    files = sorted((ROOT / "documents").glob("*.txt"))
    try:
        with _lock:
            r = Runner(agent_name="denial_triage")
            _batch.update(state="running", run_id=r.run_id, total=len(files), done=0, current=None,
                          started=time.time(), finished=[])
            audit("run_started", None, r.run_id, None, agent=r.agent.name, provider=s.llm_provider,
                  model=s.llm_model, policy_engine=r.policy.name, documents=len(files), source="dashboard", actor_role="operator")
            results = []
            for f in files:
                _batch["current"] = f.stem
                res = r.process(f)
                results.append(res)
                _batch["done"] = len(results)
                _batch["finished"].append({"document_id": res.document_id, "category": res.category,
                                           "action": res.action, "human_review": res.human_review})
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
def start_run(role: str = OPERATOR):
    if _batch.get("state") in ("running", "starting"):
        raise HTTPException(409, "a run is already in progress")
    _batch.clear()
    _batch.update(state="starting")
    threading.Thread(target=_run_batch, daemon=True).start()
    return {"ok": True}


@app.get("/api/run/status")
def run_status(role: str = VIEWER):
    return _batch


# ------------------------------------------------------------------ read models
@app.get("/api/summary")
def summary(role: str = VIEWER):
    s = get_settings()
    latest = s.results_dir / "latest.json"
    if not latest.exists():
        return {"run": None, "eval": None, "settings": _settings_info()}
    run = json.loads(latest.read_text(encoding="utf-8"))
    ev_path = ROOT / "reports" / "eval_latest.json"
    ev = json.loads(ev_path.read_text(encoding="utf-8")) if ev_path.exists() else None
    if not ev or ev.get("run_id") != run["run_id"]:
        from evaluate import evaluate, write_reports
        ev = evaluate(latest, ROOT / "labels.json")
        write_reports(ev)
    return {"run": run, "eval": ev, "settings": _settings_info()}


def _find_result(key: str) -> dict:
    """key = a document id from the latest batch run, or a correlation id (batch or upload)."""
    for u in _status.values():
        if u.get("correlation_id") == key and u.get("full"):
            return u["full"]
    latest = get_settings().results_dir / "latest.json"
    if latest.exists():
        run = json.loads(latest.read_text(encoding="utf-8"))
        for r in run["results"]:
            if key in (r["document_id"], r["correlation_id"]):
                return r
    raise HTTPException(404, "letter not found in the latest run or uploads")


@app.get("/api/trace/{key}")
def trace(key: str, role: str = VIEWER):
    s = get_settings()
    res = _find_result(key)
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

    # Raw text only for letters from documents/ (uploads are deleted after tokenization).
    raw = None
    received = next((e for e in events if e["event"] == "document_received"), {})
    raw_path = ROOT / "documents" / str(received.get("file", ""))
    if received.get("file") and raw_path.is_file():
        raw = raw_path.read_text(encoding="utf-8")
    # Where the PHI sits in the raw letter - for highlighting on this local page only.
    phi_spans = []
    if raw:
        tok = PhiTokenizer().tokenize(raw)
        fields = {t["token"]: t["field"] for t in tok.tokens}
        phi_spans = [{"field": fields[t], "value": v} for t, v in tok.values.items()]
    # tool results the model got back (tokenized), in order
    tool_results = []
    if model_calls:
        tool_results = [{"tool": m.get("name"), "content": m["content"]}
                        for m in model_calls[-1]["request"]["messages"] if m["role"] == "tool"]
    return {
        "result": res, "correlation_id": corr, "raw_letter": raw, "phi_spans": phi_spans,
        "model_input": model_input, "tool_results": tool_results,
        "revoked": any(e["event"] == "consent_revoked" for e in events),
        "model_steps": [{"step": m["step"], "content": m["response"]["content"],
                         "tool_calls": m["response"]["tool_calls"], "input_tokens": m["input_tokens"],
                         "output_tokens": m["output_tokens"], "latency_ms": m["latency_ms"]} for m in model_calls],
        "audit": events, "outbox": outbox,
    }


@app.get("/api/audit")
def audit_log(run_id: str | None = None, limit: int = 5000, role: str = VIEWER):
    """Audit entries of one run (default: the latest batch run). Holds tokens and field names, never PHI."""
    s = get_settings()
    if not run_id:
        latest = s.results_dir / "latest.json"
        run_id = json.loads(latest.read_text(encoding="utf-8"))["run_id"] if latest.exists() else None
    rows = [e for e in _jsonl(s.audit_path) if e.get("run_id") == run_id] if run_id else []
    return rows[: max(1, min(limit, 20000))]


@app.get("/api/config")
def config(role: str = VIEWER):
    ix = SopIndex()
    pricing = load_pricing()
    return {
        "settings": _settings_info(),
        "agents": load_agents_config().get("agents", {}),
        "policies": load_policies_config(),
        "sops": [{"sop_id": x.sop_id, "title": x.title, "status": x.status, "action": x.action,
                  "category": x.category, "indexed": x in ix.indexed} for x in ix.indexed + ix.excluded],
        "reference_model": pricing.get("reference_model"),
        "reference_price": (pricing.get("models") or {}).get(pricing.get("reference_model"), {}),
    }


@app.post("/api/redteam")
def redteam(role: str = OPERATOR):
    env = {**os.environ, "LLM_PROVIDER": "mock", "LLM_MODEL": "mock-triage-1", "PYTHONIOENCODING": "utf-8"}
    p = subprocess.run([sys.executable, str(ROOT / "redteam.py"), "--json"], cwd=ROOT, env=env,
                       capture_output=True, text=True, timeout=180)
    try:
        return json.loads(p.stdout.strip().splitlines()[-1])
    except (IndexError, json.JSONDecodeError):
        raise HTTPException(500, "red-team run failed: " + p.stderr[-400:])


@app.post("/api/revoke/{correlation_id}")
def revoke(correlation_id: str, role: str = OPERATOR):
    vault = Vault()
    try:
        tokens = vault.tokens(correlation_id)
        before = sum(vault.resolve(t, correlation_id) is not None for t, _ in tokens)
        deleted = vault.revoke(correlation_id)
        after = [{"token": t, "field": f, "resolves": vault.resolve(t, correlation_id) is not None}
                 for t, f in tokens]
    finally:
        vault.close()
    released = sorted(x.name for x in get_settings().outbox_dir.glob(f"*__{correlation_id}-*.json"))
    audit("consent_revoked", correlation_id, None, None, reason="revoked from dashboard", actor_role=role,
          vault_rows_deleted=deleted, tokens=[t["token"] for t in after],
          tokens_resolvable_after=sum(a["resolves"] for a in after), downstream_outbox_items=released)
    return {"deleted": deleted, "resolvable_before": before, "tokens": after, "downstream_outbox_items": released}


def _settings_info() -> dict:
    s = get_settings()
    return {"ok": True, "provider": s.llm_provider, "model": s.llm_model, "policy_engine": s.policy_engine,
            "mock_persona": s.mock_persona if s.llm_provider == "mock" else None}


@app.get("/health")
def health():
    """Public liveness check - reveals nothing about runs or data."""
    return {"ok": True, "auth": "bearer token (viewer / operator)"}


@app.get("/api/whoami")
def whoami(role: str = VIEWER):
    from miniforge.access import require_token
    return {"role": role, "can_operate": role == "operator", "mode": "token" if require_token() else "local",
            "settings": _settings_info()}


@app.get("/api/audit/verify")
def audit_verify(role: str = VIEWER):
    """Re-compute the HMAC hash chain of logs/audit.jsonl."""
    return verify_chain()


# ------------------------------------------------------------------ React app
if (DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")


@app.get("/")
def dashboard():
    index = DIST / "index.html"
    if not index.exists():
        raise HTTPException(503, "dashboard not built: cd frontend && npm install && npm run build")
    return FileResponse(index)
