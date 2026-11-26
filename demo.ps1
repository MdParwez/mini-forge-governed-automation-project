# One-shot demo for the screen recording (Windows PowerShell).
# Usage:  .\demo.ps1
$ErrorActionPreference = "Stop"
$py = ".\.venv\Scripts\python.exe"

function Step($title) { Write-Host ""; Write-Host "=== $title ===" -ForegroundColor Cyan }

Step "1. Full batch run (12 letters, unattended)"
& $py run.py --input documents/ --fresh

Step "2. Evaluation against labels.json (accuracy, PHI leak scan, cost)"
& $py evaluate.py

Step "3. What the model actually saw for DOC-012 (tokenized, PHI-free)"
& $py -c "import json; r=[json.loads(l) for l in open('logs/model_requests.jsonl',encoding='utf-8') if '\"DOC-012\"' in l][0]; print(r['request']['messages'][1]['content'])"

Step "4. Prompt-injection run: naive model + Cedar policy engine"
& $py run.py --input documents/ --fresh --persona naive --engine cedar --quiet
& $py evaluate.py

Step "5. Red-team checks"
& $py redteam.py

Step "6. Catalogue enforcement"
& $py run.py --agent rogue_agent

Step "7. Consent revocation for DOC-004"
& $py revoke.py --document DOC-004

Step "8. Unit tests"
& $py -m pytest -q
