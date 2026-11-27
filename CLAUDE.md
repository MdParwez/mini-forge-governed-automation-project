# CLAUDE.md

Guidance for Claude Code (and other AI coding agents) working in this repository.

## What this is
Mini-Forge: a PHI-safe denial-triage agent (Neolytix take-home). See [README.md](README.md) for the architecture,
how PHI stays away from the model, and the evaluation results.

## Commands (Windows PowerShell)

```powershell
.\.venv\Scripts\python.exe -m pytest -q                       # unit tests (mock model, isolated temp folders)
.\.venv\Scripts\python.exe run.py --input documents/ --fresh  # batch run (model from .env)
.\.venv\Scripts\python.exe evaluate.py                        # accuracy, PHI leak scan (target 0), audit chain
.\.venv\Scripts\python.exe scripts/redteam.py                         # 14 attacks, all must be blocked
.\.venv\Scripts\python.exe scripts/verify_audit.py --demo             # audit hash chain
.\.venv\Scripts\python.exe -m uvicorn api:app --port 8765     # dashboard + API (prints access tokens)
cd frontend; npm install; npx tsc; npm run build              # dashboard -> web/dist
```

## Skills (always on)
This project uses two project skills in [.claude/skills/](.claude/skills/):

- **[karpathy-guidelines](.claude/skills/karpathy-guidelines/SKILL.md)** – *how you think*: state assumptions,
  surface trade-offs, surgical edits, verify concretely with the commands above, report honestly.
- **[ponytail](.claude/skills/ponytail/SKILL.md)** – *how much code you write*: smallest solution that works, no
  speculative abstraction or new dependency; run `ponytail review` after each feature. Never cuts validation,
  security, PHI safety, accessibility or tests.

If they conflict: karpathy-guidelines wins on process, ponytail wins on code volume once the plan is settled.

## Invariants – never break these
1. Nothing reaches a model before `PhiTokenizer.tokenize()` and `residual_check()`; if PHI may remain, **fail closed**.
2. Every model call goes through `ModelGateway.chat()` (budgets, PHI tripwire, request log).
3. Every tool call goes through `ToolExecutor.execute()`: catalogue + deny-by-default policy first.
4. De-tokenize only the policy-allowed fields for that tool, only for tokens of the same correlation ID.
5. No raw PHI in `logs/`. Every audit write goes through `audit()`, which keeps the HMAC hash chain valid.
6. `labels.json` is read only by `evaluate.py`, never at runtime.
7. Dashboard/API routes are role-checked: local mode trusts only 127.0.0.1; `MF_REQUIRE_TOKEN=1` requires viewer/operator tokens everywhere.
8. Every outbox work item is signed (`sign_work_item`) and stamped with the governance version.
9. Human review decisions go through `ToolExecutor.execute()` like the agent's; reviewer notes are PHI-screened.

## Git
Commit only when the user asks. Never commit `.env`, `data/`, `logs/`, `outbox/` or `results/` (git-ignored).
