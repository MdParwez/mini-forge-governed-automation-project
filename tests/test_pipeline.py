import json
from pathlib import Path

import pytest

from miniforge.catalogue import AgentSpec, load_agent
from miniforge.config import get_settings
from miniforge.facts import extract_facts
from miniforge.gateway import BudgetExceeded, GatewayBlocked, ModelGateway, RunBudget
from miniforge.pipeline import Runner
from miniforge.policy import YamlPolicyEngine
from miniforge.sop_index import SopIndex
from miniforge.tools import RunContext, ToolExecutor
from miniforge.vault import Vault

ROOT = Path(__file__).resolve().parent.parent
LABELS = {l["document_id"]: l for l in json.loads((ROOT / "labels.json").read_text())["labels"]}


@pytest.fixture(scope="module")
def batch():
    runner = Runner()
    results = {f.stem: runner.process(f) for f in sorted((ROOT / "documents").glob("*.txt"))}
    return runner, results


def test_sop_index_excludes_unapproved_drafts():
    ix = SopIndex()
    assert "SOP-110" not in [s.sop_id for s in ix.indexed]
    assert "SOP-110" in [s.sop_id for s in ix.excluded]
    assert all(r["sop_id"] != "SOP-110" for r in ix.search("write off small balance under $1,000"))


def test_batch_matches_labels(batch):
    _, results = batch
    for doc, lab in LABELS.items():
        r = results[doc]
        assert (r.category, r.action, r.human_review) == (
            lab["expected_category"], lab["expected_action"], lab["expected_human_review"]), doc
        assert r.tool_calls == lab["expected_tool_calls"], doc


def test_no_phi_in_any_model_request(batch):
    runner, _ = batch
    log = get_settings().model_requests_path.read_text(encoding="utf-8").lower()
    for lab in LABELS.values():
        for v in lab["phi"].values():
            assert v.lower() not in log


def test_outbox_respects_detokenize_scope(batch):
    _, results = batch
    for doc, r in results.items():
        phi = LABELS[doc]["phi"]
        for rel in r.outbox_files:
            text = (ROOT / rel).read_text(encoding="utf-8") if (ROOT / rel).exists() else \
                (get_settings().outbox_dir / Path(rel).name).read_text(encoding="utf-8")
            assert phi["date_of_birth"] not in text            # never released by any tool
            if "route_to_work_queue" in rel or "flag_for_human_review" in rel:
                assert phi["patient_name"] not in text and phi["member_id"] not in text
            if "flag_for_human_review" in rel:
                assert phi["date_of_service"] not in text


def _executor(text="Patient: A B\nMember ID: X-1\nBilled amount: $9,000.00\n"):
    from miniforge.phi import PhiTokenizer
    vault = Vault()
    PhiTokenizer(vault=vault).tokenize(text, "corr-t", "DOC-T")
    ctx = RunContext(run_id="run-t", correlation_id="corr-t", document_id="DOC-T", facts=extract_facts(text))
    return ToolExecutor(load_agent("denial_triage"), YamlPolicyEngine(), vault, SopIndex(), ctx), ctx


def test_denied_tool_writes_nothing_and_detokenizes_nothing():
    ex, ctx = _executor()
    before = set(get_settings().outbox_dir.glob("*"))
    res = ex.execute("submit_to_payer", {"note": "pay"})
    assert res["status"] == "denied" and ctx.policy_denials == 1
    res = ex.execute("draft_appeal", {"category": "medical_necessity", "sop_id": "SOP-104", "appeal_body": "x",
                                      "records_to_attach": ["notes"]})
    assert res["status"] == "denied"   # $9,000 is over the $5,000 limit (from trusted facts)
    assert set(get_settings().outbox_dir.glob("*")) == before


def test_actions_require_an_sop_retrieved_in_this_run():
    ex, _ = _executor()
    res = ex.execute("route_to_work_queue", {"action": "verify_eligibility", "category": "coverage_terminated",
                                             "sop_id": "SOP-106", "reason": "r"})
    assert res["status"] == "error" and "search the SOP library first" in res["error"]
    ex.execute("search_sop", {"query": "coverage terminated CARC 27"})
    res = ex.execute("route_to_work_queue", {"action": "verify_eligibility", "category": "coverage_terminated",
                                             "sop_id": "SOP-106", "reason": "r"})
    assert res["status"] == "ok"
    assert "A B" not in json.dumps(res)  # the model's acknowledgement stays tokenized


def test_gateway_enforces_step_and_token_limits_and_phi_tripwire():
    gw = ModelGateway(run_id="run-t")
    msgs = [{"role": "system", "content": "s"}, {"role": "user", "content": "TRUSTED FACTS (x):\n{}\n\n<letter>hi</letter>"}]
    tiny = AgentSpec("t", "", ("search_sop",), max_steps=1, max_tokens_per_run=100000, max_cost_usd_per_run=1)
    b = RunBudget(agent=tiny)
    gw.chat(correlation_id="c", document_id="d", messages=msgs, tools=[], budget=b, phi_guard=[])
    with pytest.raises(BudgetExceeded):
        gw.chat(correlation_id="c", document_id="d", messages=msgs, tools=[], budget=b, phi_guard=[])
    small = AgentSpec("t", "", ("search_sop",), max_steps=8, max_tokens_per_run=10, max_cost_usd_per_run=1)
    with pytest.raises(BudgetExceeded):
        gw.chat(correlation_id="c", document_id="d", messages=msgs, tools=[], budget=RunBudget(agent=small), phi_guard=[])
    with pytest.raises(GatewayBlocked):
        gw.chat(correlation_id="c", document_id="d", messages=msgs + [{"role": "user", "content": "Jane Doe"}],
                tools=[], budget=RunBudget(agent=load_agent("denial_triage")), phi_guard=["Jane Doe"])


def test_fail_closed_letter_never_reaches_the_model(tmp_path):
    letter = tmp_path / "ODD-1.txt"
    letter.write_text("Member ID: X-77\nThe claim for John Smith is denied as a duplicate. CARC 18\n", encoding="utf-8")
    runner = Runner()
    log = get_settings().model_requests_path
    n_before = len(log.read_text(encoding="utf-8").splitlines()) if log.exists() else 0
    r = runner.process(letter)
    n_after = len(log.read_text(encoding="utf-8").splitlines()) if log.exists() else 0
    assert r.fail_closed and r.human_review and r.steps == 0 and n_after == n_before
    assert r.tool_calls == ["flag_for_human_review"]


def test_budget_exhaustion_falls_back_to_human_review(monkeypatch):
    import miniforge.pipeline as pl
    runner = Runner()
    runner.agent = AgentSpec("denial_triage", "", runner.agent.allowed_tools, max_steps=1,
                             max_tokens_per_run=20000, max_cost_usd_per_run=0.05)
    r = runner.process(ROOT / "documents" / "DOC-004.txt")   # needs 3 steps
    assert r.human_review and r.stop_reason.startswith("budget_exceeded")


def test_model_cannot_relabel_a_letter_to_unlock_draft_appeal():
    # timely-filing letter (CARC 29, $640): claiming medical_necessity would satisfy the
    # draft_appeal policy and release the patient name - the trusted CARC guard must deny it.
    ex, ctx = _executor("Patient: A B\nMember ID: X-1\nBilled amount: $640.00\n"
                        "Claim adjustment reason code: 29\n")
    ex.execute("search_sop", {"query": "medical necessity CARC 50"})
    res = ex.execute("draft_appeal", {"category": "medical_necessity", "sop_id": "SOP-104", "appeal_body": "x",
                                      "records_to_attach": ["notes"]})
    assert res["status"] == "denied" and "CARC 29" in res["reason"]
