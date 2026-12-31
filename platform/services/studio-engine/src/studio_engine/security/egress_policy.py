from __future__ import annotations

from urllib.parse import urlparse

from studio_engine.security.command_allowlist import is_loopback_host, is_private_or_metadata_address


class EgressPolicyError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def validate_egress_url(url: str, *, allow_loopback: bool = False) -> str:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise EgressPolicyError("EGRESS_DENIED", "Only http/https URLs are allowed.")
    host = (parsed.hostname or "").lower()
    if not host:
        raise EgressPolicyError("EGRESS_DENIED", "URL host is required.")
    if is_private_or_metadata_address(host):
        raise EgressPolicyError("EGRESS_DENIED", "Private, link-local and cloud metadata addresses are blocked.")
    if allow_loopback:
        if not is_loopback_host(host):
            raise EgressPolicyError("EGRESS_DENIED", "Only loopback preview routes are allowed for browser tools.")
    else:
        if is_loopback_host(host):
            raise EgressPolicyError("EGRESS_DENIED", "Loopback targets are not allowed for external browser tools.")
    return url


def validate_browser_preview_path(path: str) -> str:
    raw = str(path or "/").strip()
    if not raw.startswith("/") or raw.startswith("//") or ".." in raw.split("/"):
        raise EgressPolicyError("EGRESS_DENIED", "Browser tools may only navigate internal preview routes.")
    return raw
