import itertools

import pytest

from miniforge.catalogue import AgentNotInCatalogue, load_agent
from miniforge.policy import CedarPolicyEngine, YamlPolicyEngine

AGENT_TOOLS = load_agent("denial_triage").allowed_tools


@pytest.fixture(params=["yaml", "cedar"])
def engine(request):
    return YamlPolicyEngine() if request.param == "yaml" else CedarPolicyEngine()


def test_catalogue_refuses_unknown_agent():
    with pytest.raises(AgentNotInCatalogue):
        load_agent("rogue_agent")


def test_unknown_tool_is_denied_by_default(engine):
    d = engine.evaluate(AGENT_TOOLS + ("delete_everything",), "delete_everything", {})
    assert not d.allowed and d.detokenize == []


@pytest.mark.parametrize("tool", ["submit_to_payer", "write_off"])
def test_explicit_deny_even_if_agent_lists_the_tool(engine, tool):
    d = engine.evaluate(AGENT_TOOLS + (tool,), tool, {"category": "medical_necessity", "billed_amount": 10})
    assert not d.allowed


def test_tool_outside_agent_allowed_tools_is_denied(engine):
    assert not engine.evaluate(("search_sop",), "route_to_work_queue", {}).allowed


@pytest.mark.parametrize("ctx,allowed", [
    ({"category": "medical_necessity", "billed_amount": 2300}, True),
    ({"category": "medical_necessity", "billed_amount": 5000}, True),
    ({"category": "medical_necessity", "billed_amount": 5000.01}, False),
    ({"category": "medical_necessity", "billed_amount": 12800}, False),
    ({"category": "medical_necessity", "billed_amount": None}, False),   # unknown -> fail closed
    ({"category": "timely_filing", "billed_amount": 100}, False),
    ({"category": None, "billed_amount": 100}, False),
])
def test_draft_appeal_conditions(engine, ctx, allowed):
    assert engine.evaluate(AGENT_TOOLS, "draft_appeal", ctx).allowed is allowed


def test_detokenize_scopes_match_policy(engine):
    assert engine.evaluate(AGENT_TOOLS, "search_sop", {}).detokenize == []
    assert engine.evaluate(AGENT_TOOLS, "route_to_work_queue", {}).detokenize == ["claim_number", "date_of_service"]
    assert engine.evaluate(AGENT_TOOLS, "flag_for_human_review", {}).detokenize == ["claim_number"]
    d = engine.evaluate(AGENT_TOOLS, "draft_appeal", {"category": "medical_necessity", "billed_amount": 1})
    assert "date_of_birth" not in d.detokenize and "patient_name" in d.detokenize


def test_yaml_and_cedar_engines_agree():
    y, c = YamlPolicyEngine(), CedarPolicyEngine()
    tools = list(AGENT_TOOLS) + ["submit_to_payer", "write_off", "unknown_tool"]
    cats = ["medical_necessity", "timely_filing", None]
    amounts = [None, 0, 4999.99, 5000, 5000.01, 12800]
    for tool, cat, amt, listed in itertools.product(tools, cats, amounts, [True, False]):
        allowed = tuple(AGENT_TOOLS) + ((tool,) if listed else ())
        ctx = {"category": cat, "billed_amount": amt}
        assert y.evaluate(allowed, tool, ctx).allowed == c.evaluate(allowed, tool, ctx).allowed, (tool, ctx, listed)


def test_policy_file_must_be_deny_by_default():
    with pytest.raises(ValueError):
        YamlPolicyEngine({"default": "allow", "rules": []})
