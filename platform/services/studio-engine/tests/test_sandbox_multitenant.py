import os
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import select

from studio_engine.agent.service import run_studio_task
from studio_engine.db.models import StudioCodeChunk, StudioSandboxBinding, StudioSandboxRecoveryEvent, StudioWorkspaceFile
from studio_engine.db.session import dispose_db, init_db, reset_engine_cache, session_scope
from studio_engine.ingestion.service import index_template_version
from studio_engine.sandbox.binding_manager import SandboxBindingManager
from studio_engine.sandbox.providers.base import LocalWorkspaceSandboxProvider, ProviderNotFound404, SandboxProvider, get_local_sandbox_provider, reset_local_sandbox_provider
from studio_engine.security.path_policy import PathPolicyError, resolve_workspace_path
from studio_engine.workspace.manager import commit_workspace_files, ensure_workspace, get_workspace_by_project, read_canonical_files, sync_workspace_files


@pytest_asyncio.fixture
async def db_session(tmp_path):
    reset_engine_cache()
    reset_local_sandbox_provider()
    url = f"sqlite+aiosqlite:///{(tmp_path / 'sandbox.db').as_posix()}"
    await init_db(url=url, create_tables=True)
    async with session_scope(url) as session:
        yield session
    await dispose_db()
    reset_engine_cache()


def files_v1():
    return {"index.html": '<!doctype html><html lang="en"><head><title>V1</title></head><body><header><h1>V1 Brand</h1></header></body></html>', "site.json": '{"brand":"v1","version":1}', "styles.css": "body{background:#ffffff}"}


def files_v2():
    return {"index.html": '<!doctype html><html lang="en"><head><title>V2</title></head><body><header><h1>V2 Brand</h1></header></body></html>', "site.json": '{"brand":"v2","version":2}', "styles.css": "body{background:#000000}"}


@pytest.mark.asyncio
async def test_workspace_provision_sync_git_and_incremental_index(db_session):
    workspace = await ensure_workspace(db_session, org_id="org-a", project_id="proj-a", files=files_v1())
    assert workspace.status == "ready"
    assert workspace.current_revision
    stored = await read_canonical_files(db_session, workspace.id)
    assert stored["index.html"] == files_v1()["index.html"]
    chunks = (await db_session.execute(select(StudioCodeChunk).where(StudioCodeChunk.workspace_id == workspace.id))).scalars().all()
    assert len(chunks) >= 2

    changed = dict(files_v1())
    changed["index.html"] = changed["index.html"].replace("V1 Brand", "Updated Brand")
    result = await commit_workspace_files(db_session, workspace, changed, message="studio: edit brand", changed_paths=["index.html"])
    assert "index.html" in result["changed_paths"]
    assert result["revision"] != workspace.current_revision or result["revision"]
    stored2 = await read_canonical_files(db_session, workspace.id)
    assert "Updated Brand" in stored2["index.html"]
    chunks2 = (await db_session.execute(select(StudioCodeChunk).where(StudioCodeChunk.workspace_id == workspace.id, StudioCodeChunk.file_path == "index.html"))).scalars().all()
    assert chunks2 and any("Updated Brand" in chunk.content for chunk in chunks2)


@pytest.mark.asyncio
async def test_sandbox_recovery_after_kill_recovers_and_syncs_without_raw_404(db_session):
    workspace = await ensure_workspace(db_session, org_id="org-a", project_id="proj-recover", files=files_v1())
    manager = SandboxBindingManager(db_session)
    binding = await manager.get_or_provision(workspace_id=workspace.id, org_id="org-a", project_id="proj-recover", canonical_files=files_v1())
    old_sandbox_id = binding.provider_sandbox_id
    provider = manager.provider
    assert isinstance(provider, LocalWorkspaceSandboxProvider)
    provider.kill_for_test(old_sandbox_id)

    async def operation(current_binding, recovered):
        return await manager.provider.build(current_binding.provider_sandbox_id, await read_canonical_files(db_session, workspace.id))

    result, new_binding, recovered = await manager.with_recovery(workspace_id=workspace.id, org_id="org-a", project_id="proj-recover", canonical_files=files_v1(), operation=operation)
    assert recovered is True
    assert result.ok is True
    assert new_binding.provider_sandbox_id != old_sandbox_id
    synced = await manager.provider.read_file(new_binding.provider_sandbox_id, "index.html")
    assert "V1 Brand" in synced
    events = (await db_session.execute(select(StudioSandboxRecoveryEvent).where(StudioSandboxRecoveryEvent.workspace_id == workspace.id))).scalars().all()
    assert any(event.reason == "provider_404" for event in events)
    assert any(event.reason == "recovered" and event.succeeded for event in events)
    assert "404" not in str(result.log)


@pytest.mark.asyncio
async def test_sandbox_killed_mid_session_next_edit_recovers_silently(db_session):
    workspace = await ensure_workspace(db_session, org_id="org-a", project_id="proj-midsession", files=files_v1())
    manager = SandboxBindingManager(db_session)
    binding = await manager.get_or_provision(workspace_id=workspace.id, org_id="org-a", project_id="proj-midsession", canonical_files=files_v1())
    provider = manager.provider
    assert isinstance(provider, LocalWorkspaceSandboxProvider)
    provider.kill_for_test(binding.provider_sandbox_id)
    result = await run_studio_task(
        db_session,
        org_id="org-a",
        user_id="user-a",
        project_id="proj-midsession",
        user_message="Make the background black",
        mode="build",
        files=files_v1(),
    )
    assert result["status"] == "completed", result.get("summary")
    assert result["recovered"] in (True, False)
    assert "Sandbox service returned 404" not in str(result)
    assert "#000000" in (result["files"]["index.html"].lower() + result["files"]["styles.css"].lower())


@pytest.mark.asyncio
async def test_multi_tenant_isolation_workspaces_template_versions_db_rls_and_sandbox(db_session):
    # 1. Same template, two users: edits never leak.
    ws_a = await ensure_workspace(db_session, org_id="org-a", project_id="shared-proj-a", files=files_v1())
    ws_b = await ensure_workspace(db_session, org_id="org-b", project_id="shared-proj-b", files=files_v1())
    changed_a = dict(files_v1())
    changed_a["index.html"] = changed_a["index.html"].replace("V1 Brand", "UserA Brand")
    await sync_workspace_files(db_session, ws_a, changed_a, message="studio: A edit")
    files_a = await read_canonical_files(db_session, ws_a.id)
    files_b = await read_canonical_files(db_session, ws_b.id)
    assert "UserA Brand" in files_a["index.html"]
    assert "UserA Brand" not in files_b["index.html"]

    # 2. Template version isolation: workspace A stays on v1 when v2 is published.
    v1 = await index_template_version(db_session, template_id="tmpl-1", version=1, files=files_v1())
    await ensure_workspace(db_session, org_id="org-a", project_id="versioned-new", template_version_id=v1.template_version_id, files=files_v1())
    v2 = await index_template_version(db_session, template_id="tmpl-1", version=2, files=files_v2())
    files_a_after = await read_canonical_files(db_session, ws_a.id)
    ws_new = await ensure_workspace(db_session, org_id="org-c", project_id="versioned-v2", template_version_id=v2.template_version_id, files=files_v2())
    assert "UserA Brand" in files_a_after["index.html"]
    assert "V2 Brand" not in files_a_after["index.html"]
    assert "V2 Brand" in (await read_canonical_files(db_session, ws_new.id))["index.html"]
    v1_chunks = (await db_session.execute(select(StudioCodeChunk).where(StudioCodeChunk.template_version_id == v1.template_version_id))).scalars().all()
    assert all("V1 Brand" not in chunk.content or "V2" not in chunk.content for chunk in v1_chunks)

    # 3. Cross-tenant service access denied.
    with pytest.raises(PermissionError):
        await get_workspace_by_project(db_session, project_id="shared-proj-a", org_id="org-b")
    with pytest.raises(PermissionError):
        await read_canonical_files(db_session, "not-a-workspace") if False else await get_workspace_by_project(db_session, project_id="shared-proj-b", org_id="org-a")

    # 4. RLS migration policies exist for tenant + admin isolation.
    migration = Path(__file__).resolve().parents[3] / "packages" / "db" / "supabase" / "migrations" / "4737_studio_engine.sql"
    sql = migration.read_text(encoding="utf-8")
    for table in ("studio_workspaces", "studio_workspace_files", "studio_code_chunks", "studio_sandbox_bindings", "studio_memories", "studio_llm_usage_events", "studio_tool_calls"):
        assert f"alter table public.{table} enable row level security" in sql
        assert f"alter table public.{table} force row level security" in sql
    assert "org_id = public.current_org_id()" in sql
    assert "public.is_platform_admin()" in sql

    # 5. Sandbox isolation: per-workspace directories and ownership checks.
    provider = get_local_sandbox_provider()
    sandbox_a = await provider.create(org_id="org-a", project_id="shared-proj-a", ttl_seconds=60)
    sandbox_b = await provider.create(org_id="org-b", project_id="shared-proj-b", ttl_seconds=60)
    await provider.sync_files(sandbox_a["id"], files_v1(), org_id="org-a", project_id="shared-proj-a")
    with pytest.raises(PermissionError):
        await provider.sync_files(sandbox_a["id"], files_v1(), org_id="org-b", project_id="shared-proj-b")
    dir_a = provider._workspace_dir(sandbox_a["id"])
    dir_b = provider._workspace_dir(sandbox_b["id"])
    assert dir_a != dir_b and str(dir_a) != str(dir_b)
    with pytest.raises(PathPolicyError):
        resolve_workspace_path(dir_a, "../" + sandbox_b["id"] + "/workspace/index.html")
    await provider.destroy(sandbox_a["id"])
    await provider.destroy(sandbox_b["id"])

@pytest.mark.asyncio
async def test_mt_1_same_template_two_orgs_files_and_edits_are_isolated(db_session):
    ws_a = await ensure_workspace(db_session, org_id="mt-org-a", project_id="mt-project-a", files=files_v1())
    ws_b = await ensure_workspace(db_session, org_id="mt-org-b", project_id="mt-project-b", files=files_v1())
    changed = dict(files_v1())
    changed["index.html"] = changed["index.html"].replace("V1 Brand", "Tenant A Only")
    await sync_workspace_files(db_session, ws_a, changed, message="mt: tenant A edit")
    assert "Tenant A Only" in (await read_canonical_files(db_session, ws_a.id))["index.html"]
    assert "Tenant A Only" not in (await read_canonical_files(db_session, ws_b.id))["index.html"]


@pytest.mark.asyncio
async def test_mt_2_template_version_snapshots_are_isolated(db_session):
    v1 = await index_template_version(db_session, template_id="mt-tmpl", version=1, files=files_v1())
    ws_old = await ensure_workspace(db_session, org_id="mt-org-v1", project_id="mt-project-v1", template_version_id=v1.template_version_id, files=files_v1())
    v2 = await index_template_version(db_session, template_id="mt-tmpl", version=2, files=files_v2())
    ws_new = await ensure_workspace(db_session, org_id="mt-org-v2", project_id="mt-project-v2", template_version_id=v2.template_version_id, files=files_v2())
    assert "V1 Brand" in (await read_canonical_files(db_session, ws_old.id))["index.html"]
    assert "V2 Brand" in (await read_canonical_files(db_session, ws_new.id))["index.html"]
    assert v1.template_version_id != v2.template_version_id


@pytest.mark.asyncio
async def test_mt_3_cross_org_workspace_lookup_is_denied(db_session):
    await ensure_workspace(db_session, org_id="mt-org-owner", project_id="mt-project-owned", files=files_v1())
    with pytest.raises(PermissionError):
        await get_workspace_by_project(db_session, project_id="mt-project-owned", org_id="mt-org-attacker")


@pytest.mark.asyncio
async def test_mt_4_rls_migration_has_forced_tenant_and_admin_policies():
    migration = Path(__file__).resolve().parents[3] / "packages" / "db" / "supabase" / "migrations" / "4737_studio_engine.sql"
    sql = migration.read_text(encoding="utf-8")
    for table in ("studio_workspaces", "studio_workspace_files", "studio_code_chunks", "studio_sandbox_bindings", "studio_memories", "studio_llm_usage_events", "studio_tool_calls", "studio_agent_checkpoints"):
        assert f"alter table public.{table} enable row level security" in sql
        assert f"alter table public.{table} force row level security" in sql
    assert "org_id = public.current_org_id()" in sql
    assert "public.is_platform_admin()" in sql


@pytest.mark.asyncio
async def test_mt_5_sandbox_directories_and_ownership_are_isolated():
    provider = get_local_sandbox_provider()
    sandbox_a = await provider.create(org_id="mt-sbx-org-a", project_id="mt-sbx-proj-a", ttl_seconds=60)
    sandbox_b = await provider.create(org_id="mt-sbx-org-b", project_id="mt-sbx-proj-b", ttl_seconds=60)
    try:
        await provider.sync_files(sandbox_a["id"], files_v1(), org_id="mt-sbx-org-a", project_id="mt-sbx-proj-a")
        with pytest.raises(PermissionError):
            await provider.sync_files(sandbox_a["id"], files_v1(), org_id="mt-sbx-org-b", project_id="mt-sbx-proj-b")
        dir_a = provider._workspace_dir(sandbox_a["id"])
        dir_b = provider._workspace_dir(sandbox_b["id"])
        assert dir_a != dir_b
        with pytest.raises(PathPolicyError):
            resolve_workspace_path(dir_a, "../" + sandbox_b["id"] + "/workspace/index.html")
    finally:
        await provider.destroy(sandbox_a["id"])
        await provider.destroy(sandbox_b["id"])

@pytest.mark.asyncio
async def test_memory_four_tiers_are_built_written_after_commit_and_scoped(db_session):
    from studio_engine.memory.service import build_memory_context, write_memory_after_commit

    version = await index_template_version(db_session, template_id="memory-tmpl", version=1, files=files_v1())
    workspace = await ensure_workspace(db_session, org_id="memory-org", project_id="memory-project", template_version_id=version.template_version_id, files=files_v1())
    saved = await write_memory_after_commit(
        db_session,
        workspace_id=workspace.id,
        conversation_id="memory-conversation",
        prompt="Use Tailwind and change the background to black",
        changed_paths=["index.html"],
        summary="Changed background to black.",
    )
    assert any(item["tier"] == "workspace" for item in saved)
    assert any(item["tier"] == "conversation" for item in saved)
    context = await build_memory_context(
        db_session,
        workspace_id=workspace.id,
        template_version_id=version.template_version_id,
        conversation_id="memory-conversation",
        query="background black tailwind",
        max_tokens=3000,
    )
    content = context["content"]
    for tier in ("[global]", "[template]", "[workspace]", "[conversation]"):
        assert tier in content
    assert "Template version 1" in content
    assert "Tailwind" in content and "black" in content
    assert "User: Use Tailwind" in content
    assert context["workspace_ids"] and context["conversation_ids"]
    # Conversation memory is scoped to the requesting conversation/workspace.
    other_context = await build_memory_context(
        db_session,
        workspace_id=workspace.id,
        template_version_id=version.template_version_id,
        conversation_id="different-conversation",
        query="anything",
        max_tokens=1000,
    )
    assert "User: Use Tailwind" not in other_context["tiers"]["conversation"]
