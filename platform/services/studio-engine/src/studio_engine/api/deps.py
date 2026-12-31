from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Any

from fastapi import Depends, Header
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from studio_engine.config import get_settings
from studio_engine.db.models import utcnow


class AuthError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 401):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


bearer_scheme = HTTPBearer(auto_error=False)


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def sign_service_jwt(payload: dict[str, Any], *, secret: str | None = None, ttl_seconds: int | None = None) -> str:
    settings = get_settings()
    secret = secret or settings.jwt_secret
    now = int(time.time())
    claims = {**payload, "iat": now, "exp": now + int(ttl_seconds or settings.jwt_ttl_seconds)}
    header = {"alg": "HS256", "typ": "JWT"}
    head = _b64url(json.dumps(header, separators=(",", ":")).encode())
    body = _b64url(json.dumps(claims, separators=(",", ":")).encode())
    signing_input = f"{head}.{body}".encode("ascii")
    signature = _b64url(hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest())
    return f"{head}.{body}.{signature}"


def verify_service_jwt(token: str, *, secret: str | None = None) -> dict[str, Any]:
    settings = get_settings()
    secret = secret or settings.jwt_secret
    parts = token.split(".")
    if len(parts) != 3:
        raise AuthError("TOKEN_INVALID", "Invalid service token.")
    head, body, signature = parts
    expected = _b64url(hmac.new(secret.encode("utf-8"), f"{head}.{body}".encode("ascii"), hashlib.sha256).digest())
    if not hmac.compare_digest(expected, signature):
        raise AuthError("TOKEN_INVALID", "Invalid service token signature.")
    try:
        claims = json.loads(_b64url_decode(body).decode("utf-8"))
    except Exception as exc:
        raise AuthError("TOKEN_INVALID", "Invalid service token payload.") from exc
    if not isinstance(claims, dict):
        raise AuthError("TOKEN_INVALID", "Invalid service token claims.")
    exp = claims.get("exp")
    if not isinstance(exp, (int, float)) or exp < time.time():
        raise AuthError("TOKEN_EXPIRED", "Service token has expired.")
    if not claims.get("org_id") or not claims.get("user_id"):
        raise AuthError("TOKEN_INVALID", "Service token is missing required claims.")
    return claims


async def get_current_claims(credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme)) -> dict[str, Any]:
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise AuthError("UNAUTHENTICATED", "Bearer service token is required.")
    return verify_service_jwt(credentials.credentials)


def require_project_access(claims: dict[str, Any], project_id: str) -> dict[str, Any]:
    token_project = claims.get("project_id")
    if token_project and str(token_project) != str(project_id):
        from studio_engine.observability.metrics import CROSS_TENANT_ATTEMPTS
        CROSS_TENANT_ATTEMPTS.inc()
        raise AuthError("FORBIDDEN", "Service token is bound to a different project.", 403)
    return claims


def require_admin(claims: dict[str, Any]) -> dict[str, Any]:
    if not claims.get("is_admin") and not claims.get("admin"):
        raise AuthError("FORBIDDEN", "Administrator claim is required.", 403)
    return claims
