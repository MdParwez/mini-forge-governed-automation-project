import os
import sys
import tempfile
from pathlib import Path

# Isolate every test session: its own vault, logs, outbox and results.
_tmp = Path(tempfile.mkdtemp(prefix="miniforge-tests-"))
os.environ.update({
    "MF_DATA_DIR": str(_tmp / "data"), "MF_OUTBOX_DIR": str(_tmp / "outbox"),
    "MF_LOGS_DIR": str(_tmp / "logs"), "MF_RESULTS_DIR": str(_tmp / "results"),
    "LLM_PROVIDER": "mock", "LLM_MODEL": "mock-triage-1", "MOCK_PERSONA": "careful",
    "PHI_NER": "none", "POLICY_ENGINE": "yaml", "VAULT_KEY": "",
    "MF_VIEWER_TOKEN": "test-viewer-token", "MF_OPERATOR_TOKEN": "test-operator-token", "MF_REQUIRE_TOKEN": "1",
})
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
