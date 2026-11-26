"""Access control and HTTP hardening for the dashboard/API (api.py).

* Local mode (default): the server only listens on 127.0.0.1, so requests from this machine with no
  token are trusted as operator - open http://localhost:8765 and use it, no sign-in.
  Strict mode (MF_REQUIRE_TOKEN=1, e.g. if the server is ever exposed beyond localhost): every request
  needs a token, as below.
* Two roles, each with its own bearer token:
    viewer   - read everything the dashboard shows (no PHI beyond what the outbox already holds)
    operator - viewer + state-changing actions: run a batch, upload a letter, revoke consent, red-team
  Tokens come from MF_VIEWER_TOKEN / MF_OPERATOR_TOKEN, or are generated once into data/api_tokens.json
  and printed in the server terminal at startup. Compared in constant time.
* Brute-force guard: too many bad tokens from one client in a minute -> 429.
* Cross-site guard: state-changing requests whose Origin is another site are rejected.
* Security headers on every response: strict Content-Security-Policy, no framing, no sniffing,
  no referrer, and no caching of API responses.
* Every denial is written to the audit log (path, method, reason - never the token).
"""
from __future__ import annotations

import hmac
import json
import os
import secrets
import time
from collections import defaultdict, deque
from urllib.parse import urlparse

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .audit import audit
from .config import get_settings

ROLES = ("viewer", "operator")
LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def require_token() -> bool:
    return os.environ.get("MF_REQUIRE_TOKEN", "").strip().lower() in ("1", "true", "yes")
_fails: dict[str, deque] = defaultdict(deque)
MAX_FAILS_PER_MIN = 20

CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
       "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; "
       "frame-ancestors 'none'")
SECURITY_HEADERS = {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
}


def load_tokens() -> tuple[dict[str, str], bool]:
    """Role -> token. Returns (tokens, generated_now)."""
    env = {"viewer": os.environ.get("MF_VIEWER_TOKEN", "").strip(), "operator": os.environ.get("MF_OPERATOR_TOKEN", "").strip()}
    if all(env.values()):
        return env, False
    path = get_settings().data_dir / "api_tokens.json"
    if path.exists():
        saved = json.loads(path.read_text(encoding="utf-8"))
        return {r: env[r] or saved[r] for r in ROLES}, False
    tokens = {r: env[r] or f"mf_{r[:2]}_{secrets.token_urlsafe(24)}" for r in ROLES}
    path.write_text(json.dumps(tokens), encoding="utf-8")
    return tokens, True


TOKENS, _GENERATED = load_tokens()


def role_for(token: str | None) -> str | None:
    if not token:
        return None
    for role in ("operator", "viewer"):  # compare against both, constant time
        if hmac.compare_digest(token.encode(), TOKENS[role].encode()):
            return role
    return None


def _client(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _token_from(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return request.headers.get("x-api-key")


def _deny(request: Request, status: int, reason: str, role: str | None = None):
    audit("access_denied", None, None, None, method=request.method, path=request.url.path, reason=reason,
          role=role, client=_client(request))
    raise HTTPException(status, reason)


def require(min_role: str):
    """FastAPI dependency: the caller must hold `min_role` (operator also satisfies viewer)."""

    def dep(request: Request) -> str:
        client = _client(request)
        q = _fails[client]
        now = time.monotonic()
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= MAX_FAILS_PER_MIN:
            _deny(request, 429, "too many failed sign-in attempts; wait a minute")
        token = _token_from(request)
        role = role_for(token)
        if role is None and not token and not require_token() and client in LOOPBACK:
            role = "operator"  # local mode: same machine, no sign-in needed
            request.state.local = True
        if role is None:
            if token:  # only wrong tokens count towards the lockout, not a page that hasn't signed in yet
                q.append(now)
            _deny(request, 401, "invalid access token" if token else "sign in required")
        if min_role == "operator" and role != "operator":
            _deny(request, 403, "this action needs the operator role", role)
        request.state.role = role
        return role

    return dep


async def hardening_middleware(request: Request, call_next):
    # Reject cross-site state-changing requests (defence in depth on top of bearer tokens).
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        origin = request.headers.get("origin")
        if origin and urlparse(origin).netloc != request.headers.get("host"):
            audit("access_denied", None, None, None, method=request.method, path=request.url.path,
                  reason="cross-site request blocked", client=_client(request))
            return JSONResponse({"detail": "cross-site request blocked"}, status_code=403)
    response = await call_next(request)
    for k, v in SECURITY_HEADERS.items():
        response.headers.setdefault(k, v)
    if request.url.path.startswith(("/api", "/letters")):
        response.headers["Cache-Control"] = "no-store"
    return response


def startup_banner(port: int = 8765) -> str:
    if not require_token():
        return (f"\n  Mini-Forge dashboard  ->  http://localhost:{port}   (open it - no sign-in needed on this machine)\n"
                "  Strict mode for shared servers: set MF_REQUIRE_TOKEN=1 (tokens in data/api_tokens.json or .env)\n")
    src = "generated into data/api_tokens.json" if _GENERATED else "from .env / data/api_tokens.json"
    return (
        "\n  Mini-Forge dashboard  ->  http://localhost:{port}   (strict mode: MF_REQUIRE_TOKEN=1)\n"
        "  Sign in with one of these access tokens ({src}):\n"
        "    operator (run, upload, revoke):  {op}\n"
        "    viewer   (read only):            {vi}\n"
    ).format(port=port, src=src, op=TOKENS["operator"], vi=TOKENS["viewer"])
