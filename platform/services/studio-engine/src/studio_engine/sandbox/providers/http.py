from __future__ import annotations

import os
from typing import Any

import httpx

from studio_engine.sandbox.providers.base import ProviderNotFound404, ProviderTimeout, SandboxBuildResult, SandboxExecResult, SandboxProvider, SandboxUnreachable


class HttpSandboxProvider(SandboxProvider):
    """Adapter for remote isolated runtimes (E2B, Daytona, Modal, self-hosted gVisor)."""

    def __init__(self, name: str, base_url: str, token: str, *, timeout_seconds: float = 15.0):
        self.name = name
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.timeout_seconds = timeout_seconds

    async def _request(self, method: str, path: str, json_body: dict[str, Any] | None = None) -> dict[str, Any]:
        try:
            async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
                response = await client.request(method, f"{self.base_url}{path}", json=json_body, headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
        except httpx.TimeoutException as exc:
            raise ProviderTimeout("Sandbox provider timed out.") from exc
        except httpx.HTTPError as exc:
            raise SandboxUnreachable("Sandbox provider is unreachable.") from exc
        if response.status_code == 404:
            raise ProviderNotFound404("Sandbox not found.")
        if response.status_code >= 500:
            raise SandboxUnreachable(f"Sandbox provider returned {response.status_code}.")
        if response.status_code >= 400:
            raise SandboxUnreachable(f"Sandbox provider rejected request ({response.status_code}).")
        try:
            return response.json() if response.content else {}
        except ValueError:
            return {}

    async def create(self, *, org_id: str, project_id: str, ttl_seconds: int = 1800) -> dict[str, Any]:
        data = await self._request("POST", "/sandboxes", {"org_id": org_id, "project_id": project_id, "ttl_seconds": ttl_seconds})
        return {"id": str(data.get("id") or data.get("sandbox_id")), "provider": self.name, "expiresAt": data.get("expiresAt") or data.get("expires_at"), "workspace_dir": data.get("workspace_dir") or "/workspace"}

    async def sync_files(self, sandbox_id: str, files: dict[str, str], *, org_id: str | None = None, project_id: str | None = None) -> None:
        await self._request("PUT", f"/sandboxes/{sandbox_id}/files", {"files": [{"path": path, "content": content} for path, content in files.items()], "workspace_id": sandbox_id})

    async def read_file(self, sandbox_id: str, path: str) -> str:
        data = await self._request("GET", f"/sandboxes/{sandbox_id}/files/{path}")
        return str(data.get("content") or "")

    async def list_files(self, sandbox_id: str) -> dict[str, str]:
        data = await self._request("GET", f"/sandboxes/{sandbox_id}/files")
        return {str(item["path"]): str(item.get("content") or "") for item in data.get("files", []) if isinstance(item, dict) and "path" in item}

    async def delete_file(self, sandbox_id: str, path: str) -> None:
        await self._request("DELETE", f"/sandboxes/{sandbox_id}/files/{path}")

    async def build(self, sandbox_id: str, files: dict[str, str] | None = None, *, org_id: str | None = None, project_id: str | None = None) -> SandboxBuildResult:
        if files is not None:
            await self.sync_files(sandbox_id, files)
        data = await self._request("POST", f"/sandboxes/{sandbox_id}/build", {"command": "build"})
        return SandboxBuildResult(ok=bool(data.get("ok")), log=str(data.get("log") or ""), issues=list(data.get("issues") or []), duration_ms=int(data.get("duration_ms") or 0))

    async def run_command(self, sandbox_id: str, argv: list[str], *, cwd: str = "/workspace", timeout_seconds: int = 60) -> SandboxExecResult:
        data = await self._request("POST", f"/sandboxes/{sandbox_id}/exec", {"argv": argv, "cwd": cwd, "timeout_seconds": timeout_seconds})
        return SandboxExecResult(exit_code=int(data.get("exit_code") or 0), stdout=str(data.get("stdout") or ""), stderr=str(data.get("stderr") or ""))

    async def get_preview_url(self, sandbox_id: str) -> str:
        data = await self._request("POST", f"/sandboxes/{sandbox_id}/preview", {})
        return str(data.get("url") or "")

    async def health(self) -> dict[str, Any]:
        try:
            data = await self._request("GET", "/health")
            return {"ok": bool(data.get("ok", True)), "provider": self.name, "detail": data.get("detail")}
        except Exception as exc:
            return {"ok": False, "provider": self.name, "detail": type(exc).__name__}

    async def destroy(self, sandbox_id: str) -> None:
        try:
            await self._request("DELETE", f"/sandboxes/{sandbox_id}")
        except ProviderNotFound404:
            return


def provider_from_environment() -> SandboxProvider:
    from studio_engine.config import get_settings
    from studio_engine.sandbox.providers.base import get_local_sandbox_provider
    settings = get_settings()
    key = (settings.sandbox_provider or "local").lower()
    if key in ("local", "local-html"):
        return get_local_sandbox_provider()
    mappings = {
        "e2b": ("E2B_API_KEY", "https://api.e2b.dev"),
        "daytona": ("DAYTONA_API_KEY", os.environ.get("SANDBOX_SERVICE_URL", "https://app.daytona.io/api")),
        "modal": ("MODAL_TOKEN_ID", "https://api.modal.com/v1"),
        "gvisor": ("GVISOR_SANDBOX_URL", ""),
        "gvisor_self_hosted": ("GVISOR_SANDBOX_URL", ""),
        "docker": ("DOCKER_SANDBOX_URL", ""),
    }
    env_name, base = mappings.get(key, ("SANDBOX_SERVICE_URL", os.environ.get("SANDBOX_SERVICE_URL", "")))
    token = os.environ.get("SANDBOX_SERVICE_TOKEN") or os.environ.get(env_name, "")
    if not base or not token:
        return get_local_sandbox_provider()
    return HttpSandboxProvider(key, base, token, timeout_seconds=settings.sandbox_timeout_ms / 1000.0)
