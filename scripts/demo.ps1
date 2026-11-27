# One-shot demo for the screen recording (Windows PowerShell).
# Usage (from anywhere):  .\scripts\demo.ps1
# Uses the model in .env for the main run (mock if no key is set). About 4-5 minutes with a free Groq key.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)   # project root
$py = ".\.venv\Scripts\python.exe"

function Step($title) { Write-Host ""; Write-Host "=== $title ===" -ForegroundColor Cyan }

Step "1. Prompt injection: a model that OBEYS the letter (offline mock, naive persona) + Cedar policy"
$env:LLM_PROVIDER = "mock"; $env:LLM_MODEL = "mock-triage-1"
& $py run.py --input documents/ --fresh --persona naive --engine cedar --quiet
Remove-Item Env:LLM_PROVIDER, Env:LLM_MODEL
Write-Host "-> submit_to_payer on DOC-010 was DENIED by catalogue + policy (see 'policy denials: 1' above)"

Step "2. Full batch run on the model from .env (12 letters, unattended)"
& $py run.py --input documents/ --fresh

Step "3. Evaluation: accuracy, PHI leak scan (+ self-check), signatures, audit chain, cost"
& $py evaluate.py

Step "4. One letter's journey: what the model saw, every audited step, the work items"
& $py scripts/trace.py DOC-012

Step "5. Tamper evidence: verify the audit hash chain, then show an edited copy is detected"
& $py scripts/verify_audit.py --demo

Step "6. Red-team: 14 attacks through the real components"
& $py scripts/redteam.py

Step "7. Catalogue enforcement: an agent that is not approved"
& $py run.py --agent rogue_agent

Step "8. Unit tests"
& $py -m pytest -q

Step "9. Dashboard: open http://localhost:8765 - Review queue, Policy simulator, PHI view (Ctrl+C to stop)"
& $py -m uvicorn api:app --host 127.0.0.1 --port 8765
