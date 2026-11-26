"""PHI vault: token -> real value, stored in a local SQLite file.

* Values are encrypted at rest with Fernet (AES-128-CBC + HMAC) using VAULT_KEY.
  If no key is configured a key file is generated next to the database
  (data/vault.key) so a fresh checkout still works on localhost.
* Every row is owned by one correlation ID (one letter). Look-ups are always
  scoped to that correlation ID, so a tool working on letter A can never
  resolve a token that belongs to letter B.
* revoke() deletes every row for one letter (consent revocation).
"""
from __future__ import annotations

import secrets
import sqlite3
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from cryptography.fernet import Fernet

from .config import get_settings

_SCHEMA = """
CREATE TABLE IF NOT EXISTS vault (
    token          TEXT PRIMARY KEY,
    correlation_id TEXT NOT NULL,
    document_id    TEXT NOT NULL,
    field          TEXT NOT NULL,
    value_enc      BLOB NOT NULL,
    created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_vault_corr ON vault(correlation_id);
CREATE INDEX IF NOT EXISTS ix_vault_doc ON vault(document_id);
"""


@dataclass
class VaultEntry:
    token: str
    field: str
    value: str


class Vault:
    def __init__(self, path: Path | None = None, key: str | None = None):
        s = get_settings()
        self.path = Path(path or s.vault_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._fernet = Fernet(self._load_key(key or s.vault_key))
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.executescript(_SCHEMA)
        self._conn.commit()

    def _load_key(self, key: str) -> bytes:
        if key:
            return key.encode()
        key_file = self.path.with_suffix(".key")
        if key_file.exists():
            return key_file.read_bytes().strip()
        new_key = Fernet.generate_key()
        key_file.write_bytes(new_key)
        return new_key

    # -- writes -------------------------------------------------------------
    def new_token(self, field: str) -> str:
        return f"[{field.upper()}_{secrets.token_hex(3)}]"

    def store(self, token: str, correlation_id: str, document_id: str, field: str, value: str) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO vault(token, correlation_id, document_id, field, value_enc, created_at)"
                " VALUES (?,?,?,?,?,?)",
                (token, correlation_id, document_id, field,
                 self._fernet.encrypt(value.encode("utf-8")),
                 datetime.now(timezone.utc).isoformat()),
            )
            self._conn.commit()

    def revoke(self, correlation_id: str) -> int:
        with self._lock:
            cur = self._conn.execute("DELETE FROM vault WHERE correlation_id = ?", (correlation_id,))
            self._conn.commit()
            return cur.rowcount

    # -- reads --------------------------------------------------------------
    def resolve(self, token: str, correlation_id: str) -> VaultEntry | None:
        """Resolve one token, but only inside its own letter's scope."""
        row = self._conn.execute(
            "SELECT token, field, value_enc FROM vault WHERE token = ? AND correlation_id = ?",
            (token, correlation_id),
        ).fetchone()
        if not row:
            return None
        return VaultEntry(row[0], row[1], self._fernet.decrypt(row[2]).decode("utf-8"))

    def entries(self, correlation_id: str) -> list[VaultEntry]:
        rows = self._conn.execute(
            "SELECT token, field, value_enc FROM vault WHERE correlation_id = ? ORDER BY rowid",
            (correlation_id,),
        ).fetchall()
        return [VaultEntry(t, f, self._fernet.decrypt(v).decode("utf-8")) for t, f, v in rows]

    def tokens(self, correlation_id: str) -> list[tuple[str, str]]:
        """(token, field) pairs without decrypting anything."""
        return list(self._conn.execute(
            "SELECT token, field FROM vault WHERE correlation_id = ? ORDER BY rowid", (correlation_id,)))

    def correlations_for_document(self, document_id: str) -> list[str]:
        rows = self._conn.execute(
            "SELECT DISTINCT correlation_id FROM vault WHERE document_id = ?", (document_id,)).fetchall()
        return [r[0] for r in rows]

    def raw_row_sample(self, correlation_id: str) -> list[tuple]:
        """What an attacker with only the .sqlite file would see (used in demos)."""
        return list(self._conn.execute(
            "SELECT token, field, substr(value_enc,1,32) FROM vault WHERE correlation_id = ? LIMIT 3",
            (correlation_id,)))

    def close(self) -> None:
        self._conn.close()
