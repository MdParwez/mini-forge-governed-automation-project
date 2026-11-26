"""Central settings: file locations, environment variables, YAML loading.

Everything that can change between machines comes from environment variables
(loaded from a local .env file). Nothing secret is ever hard-coded.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import yaml
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


@dataclass(frozen=True)
class Settings:
    root: Path = ROOT
    config_dir: Path = ROOT / "config"
    sops_dir: Path = ROOT / "sops"
    data_dir: Path = field(default_factory=lambda: ROOT / _env("MF_DATA_DIR", "data"))
    outbox_dir: Path = field(default_factory=lambda: ROOT / _env("MF_OUTBOX_DIR", "outbox"))
    logs_dir: Path = field(default_factory=lambda: ROOT / _env("MF_LOGS_DIR", "logs"))
    results_dir: Path = field(default_factory=lambda: ROOT / _env("MF_RESULTS_DIR", "results"))
    reports_dir: Path = ROOT / "reports"

    # LLM provider: mock | openai_compat | anthropic
    llm_provider: str = field(default_factory=lambda: _env("LLM_PROVIDER", "mock").lower())
    llm_model: str = field(default_factory=lambda: _env("LLM_MODEL", "mock-triage-1"))
    llm_base_url: str = field(default_factory=lambda: _env("LLM_BASE_URL", ""))
    llm_api_key: str = field(default_factory=lambda: _env("LLM_API_KEY", ""))
    mock_persona: str = field(default_factory=lambda: _env("MOCK_PERSONA", "careful").lower())

    # policy engine: yaml | cedar
    policy_engine: str = field(default_factory=lambda: _env("POLICY_ENGINE", "yaml").lower())
    # extra PHI detector: none | presidio
    phi_ner: str = field(default_factory=lambda: _env("PHI_NER", "auto").lower())
    # Fernet key for encrypting vault values at rest (generated on first run if empty)
    vault_key: str = field(default_factory=lambda: _env("VAULT_KEY", ""))

    @property
    def vault_path(self) -> Path:
        return self.data_dir / "vault.sqlite"

    @property
    def audit_path(self) -> Path:
        return self.logs_dir / "audit.jsonl"

    @property
    def model_requests_path(self) -> Path:
        return self.logs_dir / "model_requests.jsonl"

    def ensure_dirs(self) -> None:
        for d in (self.data_dir, self.outbox_dir, self.logs_dir, self.results_dir, self.reports_dir):
            d.mkdir(parents=True, exist_ok=True)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    s = Settings()
    s.ensure_dirs()
    return s


def display_path(path: Path) -> str:
    """Project-relative path if inside the project, else absolute (always forward slashes)."""
    try:
        return path.resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return path.resolve().as_posix()


def load_yaml(path: Path) -> dict:
    with open(path, "r", encoding="utf-8") as fh:
        return yaml.safe_load(fh) or {}


def load_agents_config() -> dict:
    return load_yaml(get_settings().config_dir / "agents.yaml")


def load_policies_config() -> dict:
    return load_yaml(get_settings().config_dir / "policies.yaml")


def load_pricing() -> dict:
    return load_yaml(get_settings().config_dir / "pricing.yaml")
