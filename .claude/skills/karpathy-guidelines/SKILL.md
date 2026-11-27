---
name: karpathy-guidelines
description: How to think before and while changing code in Mini-Forge - state assumptions, surface trade-offs, make surgical edits, and verify concretely (tests, eval, red-team) before calling anything done. Use for every coding task in this repository, especially anything touching PHI handling, policy, the gateway or the evaluator.
---

# Karpathy guidelines (Mini-Forge edition)

Governs **how you think**. Inspired by Andrej Karpathy's advice on working with LLM coding agents
(be explicit, keep a human-auditable diff, verify instead of trusting). Adapted for this project.

## 1. Before writing code
- **State assumptions explicitly.** If the request is ambiguous ("make it secure", "improve accuracy"), say what you
  take it to mean. If a wrong guess would be expensive, ask first.
- **Surface trade-offs.** If there are several valid approaches (e.g. block vs. flag a prompt injection, regex vs. NER
  for a PHI type), list them with their cost and pick one with a reason. Don't silently choose.
- **Define success up front** as something checkable: a test that must pass, an eval number, a red-team row.

## 2. While changing code
- **Surgical edits only.** Touch what the task needs. No drive-by refactors, renames or reformatting.
- **Read before you write.** Open the module you are changing and its tests; follow the existing pattern
  (e.g. every new event goes through `audit()`, every new tool through `ToolExecutor.execute()`).
- **Never weaken a safety property to make something work.** In this repo that means:
  - nothing reaches the model before `PhiTokenizer.tokenize()` + `residual_check()` pass;
  - every tool call goes through the policy check first; deny by default;
  - de-tokenize only the fields the policy allows for that tool, and only tokens of the same correlation ID;
  - no raw PHI in `logs/` (audit or model log);
  - the audit log stays a valid hash chain.
- If something is genuinely confusing, say so and stop rather than pushing through.

## 3. Verify – concretely, not by vibes
Run what proves it, and report the actual output:

```powershell
.\.venv\Scripts\python.exe -m pytest -q                 # unit tests
.\.venv\Scripts\python.exe run.py --input documents/ --fresh
.\.venv\Scripts\python.exe evaluate.py                  # accuracy, PHI leaks (target 0), scope, audit chain
.\.venv\Scripts\python.exe scripts/redteam.py                   # every attack must be blocked
cd frontend; npx tsc; npm run build                     # UI changes
```

- Re-read the success criteria line by line against the diff before saying "done".
- If something wasn't verified (no API key, rate limit, UI not checked in a browser), **say so** – never imply it was.
- Report failures faithfully with the output. A fail-safe that sent a letter to human review is a result, not a
  thing to hide.

## 4. Honesty rules specific to this project
- Mock-model results are **pipeline** results; only a real-LLM run is an accuracy claim. Label which is which.
- Never tune detectors, synonyms or prompts by reading `labels.json` values into runtime code. Labels are for the
  evaluator only.
- Every number in the README must come from a run you can reproduce with the commands above.
