import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import type { AuthContext } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { requireEditorProject } from "@/features/editor-platform/access";
import { createEditorWorkspace, listEditorWorkspaces, listTemplateVersionViews } from "@/features/editor-platform/templates";
import { getProjectKnowledge, refreshProjectKnowledge, searchProjectKnowledge } from "@/features/editor-platform/knowledge";
import { extractRequirements, listRunRequirements, recordRequirementLedger, summarizeRequirementLedger } from "@/features/editor-platform/requirements";
import { createCheckpoint, getCheckpointDiff, listCheckpoints, rollbackCheckpoint } from "@/features/editor-platform/checkpoints";
import { deleteAsset, getAssetContent, listAssets, uploadAsset } from "@/features/editor-platform/assets";
import {
  createDatabaseConnection,
  listDatabaseConnections,
  listWorkspaceMigrations,
  revokeDatabaseConnection,
  runWorkspaceMigration,
  runWorkspaceQuery,
  verifyDatabaseConnection,
} from "@/features/editor-platform/database";
import { acquireWorkspaceLock, acknowledgeRunCancellation, isRunCancellationRequested, listWorkspaceLocks, releaseWorkspaceLock, requestRunCancellation } from "@/features/editor-platform/locks";
import { getSourceFile, getSourceTree, searchSource } from "@/features/editor-platform/source";
import { checkPreviewHealth, refreshWorkspacePreview } from "@/features/editor-platform/preview";
import { createRunEventStream, getRunStatus } from "@/features/editor-platform/runs";

let tempDir = "";

function suffix(): string {
  return randomUUID().slice(0, 8);
}

async function createOrg(plan: "free" | "pro" | "enterprise" = "pro"): Promise<string> {
  const store = getStore();
  const id = `ed-org-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("organizations", {
    id,
    clerk_org_id: null,
    name: `Editor Org ${id.slice(-4)}`,
    slug: `editor-${id.slice(-8)}`,
    plan,
    plan_status: "active",
    plan_source: "test",
    plan_current_period_end: null,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await store.materializeEntitlements(id, plan);
  return id;
}

function authFor(orgId: string, userId?: string, role: AuthContext["role"] = "owner"): AuthContext {
  const id = userId ?? `ed-user-${suffix()}`;
  return {
    userId: id,
    orgId,
    role,
    plan: "pro",
    email: `${id}@example.test`,
    displayName: "Editor Tester",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
  };
}

async function createPublishedTemplate(html?: string): Promise<{ templateId: string; indexHtml: string }> {
  const store = getStore();
  const indexHtml = html ?? `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Template One</title></head><body><header><a href="#about">About</a></header><main><h1>Template One</h1><p>Immutable template body for tests.</p></section></main></body></html>`;
  const { template } = await store.createTemplate(
    {
      title: `Editor Template ${suffix()}`,
      description: "Template used for editor isolation tests.",
      category: "Agency / Studio",
      framework: "HTML + Next.js",
      tier: "free",
      prompt_text: "Create a cinematic website.",
      tags: ["test"],
      source_html: indexHtml,
      files: [{ path: "README.md", content: "# Template\nOriginal template documentation." }],
      is_published: true,
      is_featured: false,
      build_status: "passed",
      build_log: "ok",
      org_id: null,
    },
    null,
  );
  return { templateId: template.id, indexHtml };
}

async function createLegacyProject(orgId: string, userId: string, files: Array<{ path: string; content: string }>): Promise<string> {
  const store = getStore();
  const id = `ed-project-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("projects", {
    id,
    org_id: orgId,
    template_id: null,
    name: "Legacy Project",
    slug: `legacy-${suffix()}`,
    description: "fixture",
    status: "draft",
    preview_url: null,
    deployed_url: null,
    current_deployment_id: null,
    sandbox_id: null,
    created_by: userId,
    last_activity_at: now,
    updated_at: now,
    archived_at: null,
    created_at: now,
  });
  for (const file of files) {
    await store.insertRow("project_files", {
      project_id: id,
      path: file.path,
      content: file.content,
      binary_key: null,
      version: 1,
      updated_by: userId,
      updated_at: now,
      created_at: now,
    });
  }
  return id;
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-editor-platform-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.EDITOR_DATABASE_DIR = join(tempDir, "databases");
  process.env.CONNECTOR_VAULT_KEY = Buffer.alloc(32, 9).toString("base64");
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  await ensureExtensionSeed();
  invalidateFeaturePolicyCache();
});

afterAll(() => {
  invalidateFeaturePolicyCache();
  delete process.env.EDITOR_DATABASE_DIR;
  delete process.env.CONNECTOR_VAULT_KEY;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Editor platform upgrade (isolation, knowledge, requirements, checkpoints, assets, DB, locks, preview, SSE)", () => {
  it("clones immutable template versions into independent per-user workspaces and enforces cross-user isolation", async () => {
    const store = getStore();
    const orgId = await createOrg("pro");
    const userA = authFor(orgId);
    const userB = authFor(orgId);
    const attackerOrg = await createOrg("pro");
    const attacker = authFor(attackerOrg);
    const { templateId } = await createPublishedTemplate();

    const versionsInitial = await listTemplateVersionViews(templateId);
    expect(versionsInitial.length).toBeGreaterThanOrEqual(1);
    expect(versionsInitial[0]?.version).toBe(1);
    const versionOneHash = versionsInitial[0]!.contentHash;

    const createdA = await createEditorWorkspace(userA, { templateId, name: "Workspace A" });
    const createdB = await createEditorWorkspace(userB, { templateId, name: "Workspace B" });
    expect(createdA.summary.project.id).not.toBe(createdB.summary.project.id);
    expect(createdA.summary.workspace.ownerUserId).toBe(userA.userId);
    expect(createdB.summary.workspace.ownerUserId).toBe(userB.userId);
    expect(createdA.templateVersion).toBe(1);
    expect(createdA.templateSnapshotHash).toBe(versionOneHash);
    expect(createdA.summary.workspace.templateSnapshotHash).toBe(versionOneHash);

    const workspaceListA = await listEditorWorkspaces(userA);
    expect(workspaceListA.some((ws) => ws.project.id === createdA.summary.project.id)).toBe(true);
    expect(workspaceListA.some((ws) => ws.project.id === createdB.summary.project.id)).toBe(false);

    // User B cannot reach user A's workspace even inside the same organization.
    await expect(requireEditorProject(userB, createdA.summary.project.id)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(requireEditorProject(attacker, createdA.summary.project.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await requireEditorProject(userA, createdA.summary.project.id)).workspace?.owner_user_id).toBe(userA.userId);

    // Mutating workspace A does not affect workspace B, the template, or the frozen snapshot.
    await store.applyFileOperations({
      orgId,
      projectId: createdA.summary.project.id,
      userId: userA.userId,
      promptMessageId: null,
      createdByAi: true,
      operations: [{ op: "update_file", path: "index.html", content: createdA.summary.project.id ? "<!doctype html><html><body><h1>Changed only in A</h1></body></html>" : "", summary: "change A" }],
    });
    const filesA = await store.getProjectFiles(createdA.summary.project.id);
    const filesB = await store.getProjectFiles(createdB.summary.project.id);
    expect(filesA.find((file) => file.path === "index.html")?.content).toContain("Changed only in A");
    expect(filesB.find((file) => file.path === "index.html")?.content).toContain("Template One");
    const templateFiles = await store.getTemplateFiles(templateId);
    expect(templateFiles.find((file) => file.path === "index.html")?.content).toContain("Template One");
    expect(filesB.find((file) => file.path === "index.html")?.content).not.toContain("Changed only in A");

    // Updating the template creates a new immutable version; old snapshots and existing workspaces keep version 1.
    const nextHtml = `<!doctype html><html><body><h1>Template Two</h1><p>Updated template version two body content for tests.</p></body></html>`;
    await store.updateTemplate(templateId, { source_html: nextHtml });
    const versionsAfter = await listTemplateVersionViews(templateId);
    expect(versionsAfter.length).toBeGreaterThanOrEqual(2);
    expect(versionsAfter.some((version) => version.version === 2 && version.contentHash !== versionOneHash)).toBe(true);
    const stillVersionOne = versionsAfter.find((version) => version.version === 1);
    expect(stillVersionOne?.contentHash).toBe(versionOneHash);
    expect((await store.getTemplateFiles(templateId)).find((file) => file.path === "index.html")?.content).toContain("Template Two");

    const createdC = await createEditorWorkspace(authFor(orgId), { templateId, name: "Workspace C" });
    expect(createdC.templateVersion).toBe(2);
    expect(createdC.templateSnapshotHash).not.toBe(versionOneHash);
    const filesC = await store.getProjectFiles(createdC.summary.project.id);
    expect(filesC.find((file) => file.path === "index.html")?.content).toContain("Template Two");
    // Workspace A still reports template version 1 and its frozen snapshot hash.
    const contextA = await requireEditorProject(userA, createdA.summary.project.id);
    expect(contextA.workspace?.template_version).toBe(1);
    expect(contextA.workspace?.template_snapshot_hash).toBe(versionOneHash);

    // Malicious identifiers are rejected before lookup.
    await expect(requireEditorProject(userA, "../" + createdA.summary.project.id)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(requireEditorProject(userA, "a/b")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("builds workspace-specific project knowledge with AST, routes, components, DB models, env requirements and incremental indexing", async () => {
    const orgId = await createOrg("pro");
    const auth = authFor(orgId);
    const projectId = await createLegacyProject(orgId, auth.userId, [
      { path: "package.json", content: JSON.stringify({ name: "knowledge-app", scripts: { build: "next build", test: "vitest run" }, dependencies: { next: "16.0.0", react: "19.0.0" }, devDependencies: { vitest: "3.0.0" } }, null, 2) },
      { path: "app/layout.tsx", content: `import type { ReactNode } from "react";\nexport default function RootLayout({ children }: { children: ReactNode }) { return <html><body>{children}</body></html>; }` },
      { path: "app/page.tsx", content: `import { Hero } from "../components/Hero";\nexport default function HomePage() { return <main><Hero /><a href="/about">About</a></main>; }` },
      { path: "components/Hero.tsx", content: `"use client";\nimport { useState } from "react";\nexport function Hero() { const [count] = useState(0); return <section id="hero"><h1>Hello {count}</h1></section>; }` },
      { path: "app/api/health/route.ts", content: `export async function GET() { return Response.json({ status: "ok" }); }` },
      { path: "app/api/health/route.test.ts", content: `import { describe, expect, it } from "vitest";\ndescribe("health", () => { it("passes", () => expect(true).toBe(true)); });` },
      { path: "supabase/migrations/0001_init.sql", content: "create table if not exists public.todos (id uuid primary key, title text not null);" },
      { path: ".env.example", content: "DATABASE_URL=postgres://localhost/example\nNEXT_PUBLIC_APP_URL=http://localhost:3000\n" },
      { path: "secrets/prod.json", content: "{\"private_key\":\"should-not-be-indexed\"}" },
    ]);

    const first = await refreshProjectKnowledge({ auth, projectId });
    expect(first.version).toBe(1);
    expect(first.knowledge.repository.projectType).toBe("next");
    expect(first.knowledge.frameworks.frontend).toBe("Next.js");
    expect(first.knowledge.frameworks.testing).toContain("vitest");
    expect(first.knowledge.components).toContain("Hero");
    expect(first.knowledge.routes.some((route) => route.path === "/api/health" || route.file === "app/api/health/route.ts")).toBe(true);
    expect(first.knowledge.database.models).toContain("todos");
    expect(first.knowledge.database.migrations).toContain("supabase/migrations/0001_init.sql");
    expect(first.knowledge.database.envRequirements).toEqual(expect.arrayContaining(["DATABASE_URL", "NEXT_PUBLIC_APP_URL"]));
    expect(first.knowledge.tests.files).toContain("app/api/health/route.test.ts");
    expect(first.knowledge.ast["app/page.tsx"]?.parsed).toBe(true);
    expect(first.knowledge.ast["components/Hero.tsx"]?.components).toContain("Hero");
    expect(first.knowledge.dependencyGraph["app/page.tsx"]?.imports).toContain("components/Hero.tsx");
    expect(first.knowledge.fileHashes["secrets/prod.json"]).toBeUndefined();
    expect(JSON.stringify(first)).not.toContain("should-not-be-indexed");

    const second = await refreshProjectKnowledge({ auth, projectId });
    expect(second.version).toBe(1);
    expect(second.knowledge.incremental.changedFiles).toEqual([]);

    await getStore().applyFileOperations({
      orgId,
      projectId,
      userId: auth.userId,
      promptMessageId: null,
      createdByAi: true,
      operations: [{ op: "create_file", path: "components/Footer.tsx", content: "export function Footer() { return <footer>Footer</footer>; }", summary: "add footer" }, { op: "update_file", path: "app/page.tsx", content: `import { Hero } from "../components/Hero";\nimport { Footer } from "../components/Footer";\nexport default function HomePage() { return <main><Hero /><Footer /></main>; }`, summary: "use footer" }],
    });
    const third = await refreshProjectKnowledge({ auth, projectId });
    expect(third.version).toBe(2);
    expect(third.knowledge.incremental.addedFiles).toContain("components/Footer.tsx");
    expect(third.knowledge.incremental.changedFiles).toContain("app/page.tsx");
    expect(third.knowledge.components).toContain("Footer");

    const cached = await getProjectKnowledge(auth, projectId);
    expect(cached?.version).toBe(2);
    expect(cached?.stale).toBe(false);

    const search = await searchProjectKnowledge(auth, projectId, "health route");
    expect(search.hits.some((hit) => hit.kind === "route" || hit.path.includes("health"))).toBe(true);

    const other = authFor(orgId);
    await expect(refreshProjectKnowledge({ auth: other, projectId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("extracts requirements, records an honest per-requirement verification ledger and never marks unevidenced requirements passed", async () => {
    const orgId = await createOrg("pro");
    const auth = authFor(orgId);
    const projectId = await createLegacyProject(orgId, auth.userId, [{ path: "index.html", content: "<html><body><h1>Hello</h1></body></html>" }]);
    const extracted = extractRequirements("Change the background to black and add an About section");
    expect(extracted.length).toBe(2);
    expect(extracted[0]?.action).toBe(true);
    expect(extracted[0]?.keywords).toEqual(expect.arrayContaining(["background", "black"]));

    const runId = `run-${suffix()}`;
    const ledger = await recordRequirementLedger({
      auth,
      projectId,
      runId,
      prompt: "Change the background to black and add an About section",
      evidence: {
        status: "succeeded",
        verificationOk: true,
        buildOk: true,
        previewOk: true,
        testsOk: true,
        changedPaths: ["index.html"],
        changedContents: [{ path: "index.html", before: "<html><body></body></html>", after: "<html><body style=\"background:#000\">black</body></html>", summary: "updated background" }],
      },
    });
    expect(ledger).toHaveLength(2);
    expect(ledger[0]?.verificationStatus).toBe("passed");
    expect(ledger[0]?.passed).toBe(true);
    expect(ledger[1]?.passed).toBe(false);
    expect(["not_verified", "failed"]).toContain(ledger[1]?.verificationStatus);
    const summary = summarizeRequirementLedger(ledger);
    expect(summary.allPassed).toBe(false);
    expect(summary.passed).toBe(1);

    const failedRun = `run-${suffix()}`;
    const failedLedger = await recordRequirementLedger({
      auth,
      projectId,
      runId: failedRun,
      prompt: "Add an API route /api/health",
      evidence: { status: "failed", verificationOk: false, buildOk: false, previewOk: false, testsOk: false, failureReason: "Build failed", changedPaths: [] },
    });
    expect(failedLedger.every((item) => item.verificationStatus === "failed" && !item.passed)).toBe(true);

    const stored = await listRunRequirements(auth, projectId, runId);
    expect(stored).toHaveLength(2);
    await expect(listRunRequirements(authFor(orgId), projectId)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("creates checkpoints with diffs, rolls back safely, and preserves audit history", async () => {
    const orgId = await createOrg("pro");
    const auth = authFor(orgId);
    const projectId = await createLegacyProject(orgId, auth.userId, [{ path: "index.html", content: "<html><body><h1>Version One</h1></body></html>" }, { path: "site.json", content: "{\"version\":1}" }]);

    const initial = await createCheckpoint({ auth, projectId, label: "initial" });
    expect(initial.fileCount).toBe(2);
    expect(initial.contentHash).toMatch(/^[a-f0-9]{64}$/);
    const duplicate = await createCheckpoint({ auth, projectId, label: "initial-again" });
    expect(duplicate.id).toBe(initial.id);

    await getStore().applyFileOperations({
      orgId,
      projectId,
      userId: auth.userId,
      promptMessageId: null,
      createdByAi: true,
      operations: [
        { op: "update_file", path: "index.html", content: "<html><body><h1>Version Two</h1></body></html>", summary: "update heading" },
        { op: "create_file", path: "notes.txt", content: "temporary note", summary: "add note" },
      ],
    });
    const diff = await getCheckpointDiff(auth, projectId, initial.id);
    expect(diff.files.some((file) => file.path === "index.html" && file.status === "modified" && file.diff.includes("Version Two"))).toBe(true);
    expect(diff.files.some((file) => file.path === "notes.txt" && file.status === "added")).toBe(true);

    const latest = await createCheckpoint({ auth, projectId, label: "after-edit" });
    expect(latest.diffSummary.some((item) => item.path === "notes.txt")).toBe(true);
    const list = await listCheckpoints(auth, projectId);
    expect(list.some((checkpoint) => checkpoint.id === latest.id)).toBe(true);
    expect(JSON.stringify(list)).not.toContain("Version One");

    const rolled = await rollbackCheckpoint(auth, projectId, initial.id);
    expect(rolled.changed.some((change) => change.path === "index.html" && change.op === "update_file")).toBe(true);
    expect(rolled.changed.some((change) => change.path === "notes.txt" && change.op === "delete_file")).toBe(true);
    const restoredFiles = await getStore().getProjectFiles(projectId);
    expect(restoredFiles.find((file) => file.path === "index.html")?.content).toContain("Version One");
    expect(restoredFiles.some((file) => file.path === "notes.txt")).toBe(false);
    expect(rolled.checkpoint.label).toBe("rollback");

    const audit = await getStore().list<Record<string, unknown>>("audit_logs", { org_id: orgId, action: "editor.checkpoint.rollback" });
    expect(audit.length).toBeGreaterThan(0);
    await expect(getCheckpointDiff(authFor(orgId), projectId, initial.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getCheckpointDiff(auth, projectId, "../etc")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("validates and isolates workspace assets, rejects dangerous uploads, and serves content safely", async () => {
    const orgId = await createOrg("pro");
    const auth = authFor(orgId);
    const projectId = await createLegacyProject(orgId, auth.userId, [{ path: "index.html", content: "<html><body>Assets</body></html>" }]);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64");
    const uploaded = await uploadAsset({ auth, projectId, name: "logo.png", mimeType: "image/png", contentBase64: png.toString("base64") });
    expect(uploaded.path).toBe("public/assets/logo.png");
    expect(uploaded.contentUrl).toContain("/assets/");
    expect(JSON.stringify(uploaded)).not.toContain(png.toString("base64"));

    const listed = await listAssets(auth, projectId);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.sizeBytes).toBe(png.length);
    const content = await getAssetContent(auth, projectId, uploaded.id);
    expect(Buffer.from(content.bytes).equals(png)).toBe(true);
    expect(content.headers["Content-Type"]).toBe("image/png");
    expect(content.headers["X-Content-Type-Options"]).toBe("nosniff");

    await expect(uploadAsset({ auth, projectId, name: "evil.svg", mimeType: "image/svg+xml", contentBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64") })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(uploadAsset({ auth, projectId, name: "evil.html", mimeType: "image/png", contentBase64: png.toString("base64") })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(uploadAsset({ auth, projectId, path: "../../.env", mimeType: "image/png", contentBase64: png.toString("base64") })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(uploadAsset({ auth, projectId, name: "fake.png", mimeType: "image/png", contentBase64: Buffer.from("not a png").toString("base64") })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const svg = await uploadAsset({ auth, projectId, name: "icon.svg", mimeType: "image/svg+xml", contentBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>').toString("base64") });
    const svgContent = await getAssetContent(auth, projectId, svg.id);
    expect(svgContent.headers["Content-Security-Policy"]).toContain("sandbox");

    await expect(listAssets(authFor(orgId), projectId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getAssetContent(authFor(orgId), projectId, uploaded.id)).rejects.toMatchObject({ code: "FORBIDDEN" });

    await deleteAsset(auth, projectId, uploaded.id);
    await expect(getAssetContent(auth, projectId, uploaded.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await listAssets(auth, projectId)).some((asset) => asset.id === uploaded.id)).toBe(false);
  });

  it("runs isolated workspace SQLite migrations/queries and stores external database credentials encrypted", async () => {
    const orgId = await createOrg("pro");
    const auth = authFor(orgId);
    const projectId = await createLegacyProject(orgId, auth.userId, [{ path: "index.html", content: "<html><body>DB</body></html>" }]);
    const otherProject = await createLegacyProject(orgId, auth.userId, [{ path: "index.html", content: "<html><body>DB 2</body></html>" }]);

    const migration = await runWorkspaceMigration({
      auth,
      projectId,
      name: "create_todos",
      sql: "create table todos (id integer primary key autoincrement, title text not null, done integer not null default 0);\ninsert into todos (title) values ('Write tests');",
    });
    expect(migration.applied).toBe(true);
    expect(migration.statements).toBe(2);
    expect(migration.namespace).toMatch(/^ws_[a-f0-9]{16}$/);
    expect(migration.migrationFile).toMatch(/^db\/migrations\//);
    const migrationFiles = await getStore().getProjectFiles(projectId);
    expect(migrationFiles.some((file) => file.path === migration.migrationFile)).toBe(true);

    const query = await runWorkspaceQuery({ auth, projectId, sql: "select id, title, done from todos order by id" });
    expect(query.rowCount).toBe(1);
    expect(query.rows[0]?.title).toBe("Write tests");
    expect(query.namespace).toBe(migration.namespace);

    // Workspace isolation: the other project has a separate SQLite database namespace/file.
    const otherQuery = await runWorkspaceQuery({ auth, projectId: otherProject, sql: "select name from sqlite_master where type = 'table'" });
    expect(otherQuery.namespace).not.toBe(migration.namespace);
    expect(otherQuery.rows.some((row) => row.name === "todos")).toBe(false);

    // SQL safety: destructive/admin statements and write queries through the read endpoint are blocked.
    await expect(runWorkspaceMigration({ auth, projectId, name: "destroy", sql: "drop table todos;" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(runWorkspaceMigration({ auth, projectId, name: "attach", sql: "attach database '/etc/passwd' as x;" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(runWorkspaceQuery({ auth, projectId, sql: "delete from todos" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(runWorkspaceQuery({ auth, projectId, sql: "select * from todos; drop table todos" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const failedMigration = await runWorkspaceMigration({ auth, projectId, name: "broken", sql: "create table broken (id integer primary key" });
    expect(failedMigration.applied).toBe(false);
    expect(failedMigration.migration.status).toBe("failed");
    expect((await listWorkspaceMigrations(auth, projectId)).some((item) => item.status === "failed")).toBe(true);
    await expect(runWorkspaceQuery({ auth: authFor(orgId), projectId, sql: "select 1" })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const secret = "postgres://user:super-secret-db-password@db.example.com:5432/appdb";
    const connection = await createDatabaseConnection({
      auth,
      projectId,
      name: "Production replica",
      provider: "postgresql",
      environment: "development",
      connectionMetadata: { host: "db.example.com", port: 5432, database: "appdb" },
      credentials: secret,
    });
    expect(connection.status).toBe("configured");
    expect(connection.credentialFingerprint).toMatch(/^[a-f0-9]{16}$/);
    const serialized = JSON.stringify(connection);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("super-secret-db-password");
    const storedRow = await getStore().getOne<Record<string, unknown>>("project_database_connections", { id: connection.id });
    expect(typeof storedRow?.encrypted_credentials).toBe("string");
    expect(String(storedRow?.encrypted_credentials)).not.toContain("super-secret-db-password");
    expect(String(storedRow?.encrypted_credentials)).not.toContain(secret);

    const listed = await listDatabaseConnections(auth, projectId);
    expect(listed.some((item) => item.id === connection.id)).toBe(true);
    expect(JSON.stringify(listed)).not.toContain(secret);

    // Private/metadata hosts and secret-bearing metadata are rejected.
    await expect(createDatabaseConnection({ auth, projectId, name: "Local", provider: "postgresql", connectionMetadata: { host: "127.0.0.1", port: 5432 }, credentials: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createDatabaseConnection({ auth, projectId, name: "Meta", provider: "postgresql", connectionMetadata: { password: "oops" }, credentials: "x" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const sqliteConnection = await createDatabaseConnection({ auth, projectId, name: "Workspace DB", provider: "sqlite", credentials: "workspace-isolated" });
    const verified = await verifyDatabaseConnection(auth, projectId, sqliteConnection.id);
    expect(verified.verified).toBe(true);
    const revoked = await revokeDatabaseConnection(auth, projectId, sqliteConnection.id);
    expect(revoked.status).toBe("revoked");
    expect((await listDatabaseConnections(auth, projectId)).some((item) => item.id === sqliteConnection.id)).toBe(false);
    await expect(listDatabaseConnections(authFor(orgId), projectId)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("enforces workspace locks, supports cancellation, and maps honest run statuses/SSE events", async () => {
    const orgId = await createOrg("pro");
    const auth = authFor(orgId);
    const projectId = await createLegacyProject(orgId, auth.userId, [{ path: "index.html", content: "<html><body>Runs</body></html>" }]);
    const lock = await acquireWorkspaceLock({ auth, projectId, lockKey: "workspace", taskType: "ai_edit", ttlSeconds: 60 });
    expect(lock.status).toBe("active");
    const reentrant = await acquireWorkspaceLock({ auth, projectId, lockKey: "workspace", taskType: "ai_edit", ttlSeconds: 60, allowReuse: true });
    expect(reentrant.id).toBe(lock.id);
    expect(reentrant.reused).toBe(true);
    // Reuse must be explicit: a second default acquire from the same user conflicts too.
    await expect(acquireWorkspaceLock({ auth, projectId, lockKey: "workspace", taskType: "ai_edit" })).rejects.toMatchObject({ code: "CONFLICT", status: 409, details: { code: "WORKSPACE_LOCKED" } });
    expect((await listWorkspaceLocks(auth, projectId)).some((item) => item.id === lock.id)).toBe(true);

    // Simulate an active lock owned by another user to verify 409 conflict without cross-workspace bypass.
    await getStore().updateRows("editor_workspace_locks", { id: lock.id }, { user_id: "another-user" });
    await expect(acquireWorkspaceLock({ auth, projectId, lockKey: "workspace" })).rejects.toMatchObject({ code: "CONFLICT", status: 409, details: { code: "WORKSPACE_LOCKED" } });
    await expect(releaseWorkspaceLock({ auth, projectId, lockId: lock.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const released = await releaseWorkspaceLock({ auth: authFor(orgId), projectId, lockId: lock.id }).catch(() => null);
    expect(released).toBeNull();

    // Stale lock expiry allows a new acquisition.
    const second = await acquireWorkspaceLock({ auth, projectId, lockKey: "preview", ttlSeconds: 10 });
    await getStore().updateRows("editor_workspace_locks", { id: second.id }, { expires_at: new Date(Date.now() - 1000).toISOString() });
    const fresh = await acquireWorkspaceLock({ auth, projectId, lockKey: "preview", ttlSeconds: 30 });
    expect(fresh.id).not.toBe(second.id);
    await releaseWorkspaceLock({ auth, projectId, lockId: fresh.id });

    // Cancellation resolves by idempotency key and persists ack state.
    const userMessage = await getStore().addChatMessage({ session_id: "cancel-session", project_id: projectId, role: "user", content: "Make change" });
    const run = await getStore().createGenerationRun({
      project_id: projectId,
      session_id: "cancel-session",
      org_id: orgId,
      user_id: auth.userId,
      model_config_id: null,
      prompt_message_id: userMessage.id,
      idempotency_key: `cancel-key-${suffix()}`,
    });
    const studioRun = await getStore().insertRow("studio_agent_runs", {
      org_id: orgId,
      project_id: projectId,
      session_id: "cancel-session",
      generation_run_id: run.id,
      user_id: auth.userId,
      model_id: "studio-local-v1",
      model_provider: "getlayers",
      user_prompt: "Make change",
      task_type: "MIXED",
      plan: { taskType: "MIXED" },
      status: "running",
      stages: [
        { stage: "planning", status: "completed" },
        { stage: "context", status: "completed" },
        { stage: "editing", status: "running" },
      ],
      tool_calls: [],
      verification: {},
      token_usage: {},
      summary: null,
      error: null,
      completed_at: null,
      updated_at: new Date().toISOString(),
    });
    const status = await getRunStatus(auth, projectId, String(studioRun.id));
    expect(status?.label).toBe("Editing");
    expect(status?.terminal).toBe(false);
    const cancel = await requestRunCancellation({ auth, projectId, idempotencyKey: run.idempotency_key ?? "", reason: "test cancel" });
    expect(cancel.runId).toBe(String(studioRun.id));
    expect(cancel.alreadyFinished).toBe(false);
    expect(await isRunCancellationRequested(orgId, projectId, [String(studioRun.id)])).toBe(true);
    await acknowledgeRunCancellation(orgId, projectId, [String(studioRun.id)]);
    expect(await isRunCancellationRequested(orgId, projectId, [String(studioRun.id)])).toBe(false);

    // Completed run status with requirement ledger becomes "Partially completed" when some requirements did not pass.
    await getStore().insertRow("editor_task_requirements", {
      org_id: orgId,
      project_id: projectId,
      run_id: String(studioRun.id),
      user_id: auth.userId,
      requirement_index: 0,
      description: "Change heading",
      target_files: ["index.html"],
      planned_changes: [],
      actual_changes: [],
      verification_method: "studio_verification",
      verification_status: "passed",
      verification_detail: "ok",
      passed: true,
      updated_at: new Date().toISOString(),
    });
    await getStore().insertRow("editor_task_requirements", {
      org_id: orgId,
      project_id: projectId,
      run_id: String(studioRun.id),
      user_id: auth.userId,
      requirement_index: 1,
      description: "Add backend endpoint",
      target_files: [],
      planned_changes: [],
      actual_changes: [],
      verification_method: "studio_verification",
      verification_status: "failed",
      verification_detail: "no files changed",
      passed: false,
      updated_at: new Date().toISOString(),
    });
    await getStore().updateRows("studio_agent_runs", { id: studioRun.id }, { status: "succeeded", summary: "Partially done", updated_at: new Date().toISOString() });
    const completed = await getRunStatus(auth, projectId, String(studioRun.id));
    expect(completed?.status).toBe("partial");
    expect(completed?.label).toBe("Partially completed");
    expect(completed?.terminal).toBe(true);
    await expect(getRunStatus(authFor(orgId), projectId, String(studioRun.id))).rejects.toMatchObject({ code: "FORBIDDEN" });

    const stream = createRunEventStream(auth, projectId, String(studioRun.id));
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (let i = 0; i < 10; i += 1) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) text += decoder.decode(value, { stream: true });
      if (text.includes("event: done")) break;
    }
    expect(text).toContain("event: status");
    expect(text).toContain("Partially completed");
    expect(text).toContain("event: done");
  });

  it("provides an authorized read-only source explorer with tree, redaction, changed indicators, search and selection-range reads", async () => {
    const orgId = await createOrg("pro");
    const userA = authFor(orgId);
    const userB = authFor(orgId);
    const projectId = await createLegacyProject(orgId, userA.userId, [
      { path: "app/page.tsx", content: "export default function Page() {\n  return <main><h1>Hello</h1></main>;\n}\n" },
      { path: "app/components/Card.tsx", content: "export function Card() {\n  return <article>Card</article>;\n}\n" },
      { path: "index.html", content: "<html><body><h1>Hello</h1><p>key sk-live-super-secret-value-1234567890</p></body></html>" },
      { path: ".env", content: "OPENAI_API_KEY=sk-live-should-not-leak-1234567890" },
      { path: "secrets/keys.json", content: "{\"secret\":\"hidden\"}" },
    ]);
    const tree = await getSourceTree({ auth: userA, projectId });
    expect(tree.files.some((file) => file.path === "app/page.tsx")).toBe(true);
    expect(tree.files.some((file) => file.path === ".env")).toBe(false);
    expect(tree.files.some((file) => file.path === "secrets/keys.json")).toBe(false);
    expect(tree.excludedSensitiveCount).toBe(2);
    expect(tree.tree.some((node) => node.type === "folder" && node.name === "app")).toBe(true);
    expect(JSON.stringify(tree)).not.toContain("sk-live-should-not-leak");

    const file = await getSourceFile({ auth: userA, projectId, path: "index.html" });
    expect(file.language).toBe("html");
    expect(file.lines.length).toBeGreaterThan(0);
    expect(file.redacted).toBe(true);
    expect(file.content).not.toContain("sk-live-super-secret-value-1234567890");
    expect(file.content).toContain("[REDACTED_API_KEY]");

    const partial = await getSourceFile({ auth: userA, projectId, path: "app/page.tsx", startLine: 2, endLine: 2 });
    expect(partial.lines).toHaveLength(1);
    expect(partial.lines[0]?.number).toBe(2);
    expect(partial.startLine).toBe(2);
    await expect(getSourceFile({ auth: userA, projectId, path: ".env" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getSourceFile({ auth: userA, projectId, path: "../outside" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(getSourceTree({ auth: userB, projectId })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const search = await searchSource({ auth: userA, projectId, query: "Hello" });
    expect(search.matches.some((match) => match.path === "index.html")).toBe(true);
    expect(JSON.stringify(search)).not.toContain("sk-live-super-secret-value-1234567890");

    // Changed indicators reflect edits compared with the template baseline / AI edits.
    await getStore().applyFileOperations({
      orgId,
      projectId,
      userId: userA.userId,
      promptMessageId: null,
      createdByAi: true,
      operations: [{ op: "update_file", path: "app/page.tsx", content: "export default function Page() {\n  return <main><h1>Changed</h1></main>;\n}\n", summary: "edit" }],
    });
    const editedTree = await getSourceTree({ auth: userA, projectId });
    expect(editedTree.changedFiles).toContain("app/page.tsx");
    const editedFile = await getSourceFile({ auth: userA, projectId, path: "app/page.tsx" });
    expect(editedFile.changed).toBe(true);

    const audit = await getStore().list<Record<string, unknown>>("audit_logs", { org_id: orgId, action: "editor.source.viewed" });
    expect(audit.length).toBeGreaterThan(0);
  });

  it("reports preview health honestly without provisioning on GET and confirms workspace version on refresh", async () => {
    const orgId = await createOrg("pro");
    const auth = authFor(orgId);
    const projectId = await createLegacyProject(orgId, auth.userId, [{ path: "index.html", content: "<!doctype html><html><head><title>Preview</title></head><body><h1>Preview</h1></body></html>" }]);
    const before = await checkPreviewHealth({ auth, projectId, provisionIfMissing: false });
    expect(before.preview).toBe("recovering");
    expect(await getStore().list("project_sandbox_bindings", { project_id: projectId })).toHaveLength(0);

    const refreshed = await refreshWorkspacePreview({ auth, projectId });
    expect(refreshed.signedPreview.url).toContain("/preview/");
    expect(refreshed.versionConfirmed).toBe(true);
    expect(refreshed.projectVersion).toMatch(/^[a-f0-9]{64}$/);
    expect(refreshed.health.preview).toBe("ready");
    expect(refreshed.health.previewUrlOk).toBe(true);
    expect(refreshed.syncedFiles).toBeGreaterThan(0);
    const healthRows = await getStore().list<Record<string, unknown>>("editor_preview_health_checks", { project_id: projectId });
    expect(healthRows.length).toBeGreaterThan(0);
    const metrics = await getStore().list<Record<string, unknown>>("editor_performance_metrics", { project_id: projectId, metric_key: "preview.refresh" });
    expect(metrics.length).toBeGreaterThan(0);
    const audit = await getStore().list<Record<string, unknown>>("audit_logs", { org_id: orgId, action: "editor.preview.refreshed" });
    expect(audit.length).toBeGreaterThan(0);
    await expect(refreshWorkspacePreview({ auth: authFor(orgId), projectId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
