from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio_engine.config import get_settings
from studio_engine.db.models import StudioSandboxBinding, StudioSandboxRecoveryEvent, utcnow
from studio_engine.observability.logging import log_event
from studio_engine.observability.metrics import ACTIVE_SANDBOXES, SANDBOX_PROVISION_DURATION, SANDBOX_RECOVERY
from studio_engine.sandbox.providers.base import ProviderNotFound404, ProviderTimeout, SandboxProvider, SandboxUnavailableError, SandboxUnreachable
from studio_engine.sandbox.providers.http import provider_from_environment
from studio_engine.sandbox.sync import sync_canonical_files


class SandboxBindingManager:
    def __init__(self, session: AsyncSession, provider: SandboxProvider | None = None):
        self.session = session
        self.provider = provider or provider_from_environment()
        self.settings = get_settings()

    async def get_active_binding(self, workspace_id: str) -> StudioSandboxBinding | None:
        now = datetime.now(timezone.utc)
        rows = (await self.session.execute(select(StudioSandboxBinding).where(StudioSandboxBinding.workspace_id == workspace_id, StudioSandboxBinding.status.in_(["ready", "degraded"])).order_by(StudioSandboxBinding.created_at.desc()))).scalars().all()
        for row in rows:
            expires = row.expires_at
            if expires is not None and expires.tzinfo is None:
                expires = expires.replace(tzinfo=timezone.utc)
            if expires is None or expires > now:
                return row
            row.status = "expired"
        await self.session.flush()
        return None

    async def _record_recovery(self, workspace_id: str, *, old_sandbox_id: str | None, new_sandbox_id: str | None, reason: str, latency_ms: int, succeeded: bool, error_detail: str | None = None) -> None:
        self.session.add(StudioSandboxRecoveryEvent(workspace_id=workspace_id, old_sandbox_id=old_sandbox_id, new_sandbox_id=new_sandbox_id, reason=reason[:300], recovery_latency_ms=latency_ms, succeeded=succeeded, error_detail=(error_detail or "")[:500] or None, created_at=utcnow()))
        await self.session.flush()
        SANDBOX_RECOVERY.labels(reason=reason[:60] or "unknown").inc()

    async def provision_fresh(self, *, workspace_id: str, org_id: str, project_id: str, canonical_files: dict[str, str]) -> StudioSandboxBinding:
        started = time.perf_counter()
        active_count = (await self.session.execute(select(func.count()).select_from(StudioSandboxBinding).where(StudioSandboxBinding.status.in_(["ready", "degraded"])))).scalar() or 0
        if active_count >= self.settings.sandbox_max_per_org * 10:
            raise SandboxUnavailableError("capacity_exhausted")
        try:
            created = await self.provider.create(org_id=org_id, project_id=project_id, ttl_seconds=self.settings.sandbox_ttl_seconds)
            sandbox_id = str(created["id"])
            expires_at = datetime.fromisoformat(str(created["expiresAt"]).replace("Z", "+00:00")) if created.get("expiresAt") else datetime.now(timezone.utc) + timedelta(seconds=self.settings.sandbox_ttl_seconds)
            stamp = utcnow()
            binding = StudioSandboxBinding(workspace_id=workspace_id, provider_key=self.provider.name, provider_sandbox_id=sandbox_id, status="provisioning", workspace_dir="/workspace", last_health_check_at=None, expires_at=expires_at, created_at=stamp)
            self.session.add(binding)
            await self.session.flush()
            health = await self.provider.health()
            if not health.get("ok", True):
                raise SandboxUnreachable("Sandbox health check failed.")
            await sync_canonical_files(self.provider, sandbox_id, canonical_files, org_id=org_id, project_id=project_id)
            previous = (await self.session.execute(select(StudioSandboxBinding).where(StudioSandboxBinding.workspace_id == workspace_id, StudioSandboxBinding.id != binding.id, StudioSandboxBinding.status.in_(["ready", "degraded"])))).scalars().all()
            for old in previous:
                old.status = "expired"
                try:
                    await self.provider.destroy(old.provider_sandbox_id)
                except Exception:
                    pass
            binding.status = "ready"
            binding.last_health_check_at = utcnow()
            await self.session.flush()
            SANDBOX_PROVISION_DURATION.labels(provider=self.provider.name).observe(time.perf_counter() - started)
            ACTIVE_SANDBOXES.set(active_count + 1)
            return binding
        except (ProviderTimeout, SandboxUnreachable) as exc:
            raise SandboxUnavailableError("provider_down") from exc
        except SandboxUnavailableError:
            raise
        except Exception as exc:
            log_event("studio.sandbox.provision_failed", level="warn", error=type(exc).__name__)
            raise SandboxUnavailableError("provider_down") from exc

    async def get_or_provision(self, *, workspace_id: str, org_id: str, project_id: str, canonical_files: dict[str, str]) -> StudioSandboxBinding:
        binding = await self.get_active_binding(workspace_id)
        if binding is not None:
            health = await self.provider.health()
            if health.get("ok"):
                try:
                    await self.provider.sync_files(binding.provider_sandbox_id, canonical_files, org_id=org_id, project_id=project_id)
                    binding.last_health_check_at = utcnow()
                    binding.expires_at = datetime.now(timezone.utc) + timedelta(seconds=self.settings.sandbox_active_ttl_seconds)
                    await self.session.flush()
                    return binding
                except ProviderNotFound404:
                    old_id = binding.provider_sandbox_id
                    binding.status = "failed"
                    await self.session.flush()
                    await self._record_recovery(workspace_id, old_sandbox_id=old_id, new_sandbox_id=None, reason="provider_404", latency_ms=0, succeeded=False)
            else:
                binding.status = "failed"
                await self.session.flush()
        return await self.provision_fresh(workspace_id=workspace_id, org_id=org_id, project_id=project_id, canonical_files=canonical_files)

    async def with_recovery(
        self,
        *,
        workspace_id: str,
        org_id: str,
        project_id: str,
        canonical_files: dict[str, str],
        operation: Callable[[StudioSandboxBinding, bool], Awaitable[Any]],
    ) -> tuple[Any, StudioSandboxBinding, bool]:
        started = time.perf_counter()
        existing = await self.get_active_binding(workspace_id)
        previous_sandbox_id = existing.provider_sandbox_id if existing is not None else None
        binding = await self.get_or_provision(workspace_id=workspace_id, org_id=org_id, project_id=project_id, canonical_files=canonical_files)
        initial_recovered = bool(previous_sandbox_id and binding.provider_sandbox_id != previous_sandbox_id)
        if initial_recovered:
            await self._record_recovery(workspace_id, old_sandbox_id=previous_sandbox_id, new_sandbox_id=binding.provider_sandbox_id, reason="recovered", latency_ms=int((time.perf_counter() - started) * 1000), succeeded=True)
        try:
            result = await operation(binding, initial_recovered)
            return result, binding, initial_recovered
        except ProviderNotFound404:
            old_id = binding.provider_sandbox_id
            binding.status = "failed"
            await self.session.flush()
            await self._record_recovery(workspace_id, old_sandbox_id=old_id, new_sandbox_id=None, reason="provider_404", latency_ms=int((time.perf_counter() - started) * 1000), succeeded=False)
            try:
                await self.provider.destroy(old_id)
            except Exception:
                pass
            new_binding = await self.provision_fresh(workspace_id=workspace_id, org_id=org_id, project_id=project_id, canonical_files=canonical_files)
            try:
                result = await operation(new_binding, True)
                await self._record_recovery(workspace_id, old_sandbox_id=old_id, new_sandbox_id=new_binding.provider_sandbox_id, reason="recovered", latency_ms=int((time.perf_counter() - started) * 1000), succeeded=True)
                return result, new_binding, True
            except Exception as second_error:
                await self._record_recovery(workspace_id, old_sandbox_id=old_id, new_sandbox_id=new_binding.provider_sandbox_id, reason=f"retry_failed:{type(second_error).__name__}", latency_ms=int((time.perf_counter() - started) * 1000), succeeded=False, error_detail=str(second_error))
                raise SandboxUnavailableError("retry_failed") from second_error
        except ProviderTimeout as exc:
            raise SandboxUnavailableError("provider_down") from exc
        except SandboxUnreachable as exc:
            raise SandboxUnavailableError("provider_down") from exc

    async def destroy_binding(self, binding: StudioSandboxBinding) -> None:
        try:
            await self.provider.destroy(binding.provider_sandbox_id)
        except Exception:
            pass
        binding.status = "destroyed"
        await self.session.flush()
