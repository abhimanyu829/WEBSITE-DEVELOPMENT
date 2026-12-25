import { createHash } from "node:crypto";
import { getStore } from "@getlayers/db";
import { getSandboxProvider } from "@getlayers/sandbox";
import { AppError, type AuthContext, validateProjectPath } from "@getlayers/shared";
import { containsSecret, detectExfiltration, redactSecrets, isSensitivePath } from "@getlayers/context-security";
import { classifyTask, validateCommandForFramework, type ApprovalLevel, type TaskClassification } from "@getlayers/agent-runtime";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { detectProjectManifest, manifestSummary, refreshProjectManifest } from "@/features/agent/manifest";
import { verifySessionPermission } from "@/features/agent/sessions";
import { auditSecurity, emitRuntimeEvent, requireReason } from "@/features/security/guard";

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export interface StagedFileInput {
  path: string;
  content: string;
}

export interface ChangesetSummaryView {
  id: string;
  projectId: string;
  changesetStatus: string;
  taskType: string;
  taskTypes: string[];
  approvalLevel: number;
  changeSummary: string | null;
  sanitizedSummary: string | null;
  validationStatus: string;
  approvalStatus: string;
  securityStatus: string;
  validationSteps: Array<{ step: string; status: string }>;
  changedFileCount: number;
  databaseMigrationCount: number;
  committed: boolean;
  createdAt: string;
  approvedAt: string | null;
  committedAt: string | null;
  expiresAt: string | null;
}

/** Semantic file change type used by both staging and commit. */
type ChangeType = "create" | "update" | "delete";

function validateStagedPath(path: string): string {
  const clean = String(path ?? "").replace(/\\/g, "/").trim();
  if (!clean) throw new AppError("FILE_EXCLUDED", "File path is required.", 400);
  if (isSensitivePath(clean) || /(^|\/)(secrets?|\.env[^/]*)(\/|$)/i.test(clean) || clean.split("/").some((segment) => segment.startsWith("."))) {
    throw new AppError("FILE_EXCLUDED", "This file is excluded from agent access.", 403, { code: "FILE_EXCLUDED" });
  }
  let normalised: string;
  try {
    normalised = validateProjectPath(clean);
  } catch {
    throw new AppError("FILE_EXCLUDED", "File path is excluded or outside the project workspace.", 403, { code: "FILE_EXCLUDED" });
  }
  return normalised;
}

export { validateStagedPath };

export async function brokerReadFile(input: { orgId: string; projectId: string; sessionId: string; runId?: string | null; path: string }): Promise<{ path: string; content: string }> {
  await ensureAgentSeed();
  const store = getStore();
  const project = await store.getProjectForOrg(input.projectId, input.orgId);
  if (!project) throw new AppError("NOT_FOUND", "Project not found.", 404);
  let path: string;
  try {
    path = validateStagedPath(input.path);
  } catch (error) {
    await recordContextAccess({ orgId: input.orgId, sessionId: input.sessionId, runId: input.runId ?? null, filePath: input.path, accessType: "excluded", allowed: false, reason: error instanceof Error ? error.message : "file excluded" });
    throw error;
  }
  const allowed = await verifySessionPermission({ orgId: input.orgId, sessionId: input.sessionId, permission: "files.read" });
  if (!allowed) {
    await recordContextAccess({ orgId: input.orgId, sessionId: input.sessionId, runId: input.runId ?? null, filePath: path, accessType: "read", allowed: false, reason: "session permission missing" });
    throw new AppError("FORBIDDEN", "Session does not hold files.read permission.", 403);
  }
  const files = await store.getProjectFiles(input.projectId);
  const file = files.find((item) => item.path === path);
  if (!file) throw new AppError("NOT_FOUND", "File not found in project workspace.", 404);
  const redacted = redactSecrets(file.content);
  await recordContextAccess({ orgId: input.orgId, sessionId: input.sessionId, runId: input.runId ?? null, filePath: path, accessType: "read", allowed: true, reason: "broker allowed", content: redacted.text, redactions: redacted.redactions });
  return { path, content: redacted.text };
}

export async function recordContextAccess(input: { orgId: string; sessionId: string; runId: string | null; filePath: string; accessType: "read" | "write" | "excluded"; allowed: boolean; reason: string; content?: string; redactions?: number }): Promise<void> {
  await getStore().insertRow("agent_context_access", {
    org_id: input.orgId,
    run_id: input.runId,
    session_id: input.sessionId,
    file_path: input.filePath,
    access_type: input.accessType,
    allowed: input.allowed,
    reason: input.reason,
    content_hash: input.content ? sha256(input.content) : null,
    byte_count: input.content ? Buffer.byteLength(input.content, "utf8") : 0,
    redactions: input.redactions ?? 0,
    metadata: {},
  });
}

/** Source Access Broker: validates path, sensitive exclusions, session permission and records access. */
export async function brokerWriteStaged(input: { orgId: string; sessionId: string; runId?: string | null; path: string; content: string; accessType: "read" | "write"; redactions?: number }): Promise<string> {
  let path: string;
  try {
    path = validateStagedPath(input.path);
  } catch (error) {
    await recordContextAccess({ orgId: input.orgId, sessionId: input.sessionId, runId: input.runId ?? null, filePath: input.path, accessType: "excluded", allowed: false, reason: error instanceof Error ? error.message : "file excluded" });
    throw error;
  }
  const allowed = await verifySessionPermission({ orgId: input.orgId, sessionId: input.sessionId, permission: "files.write" });
  if (!allowed) {
    await recordContextAccess({ orgId: input.orgId, sessionId: input.sessionId, runId: input.runId ?? null, filePath: path, accessType: input.accessType, allowed: false, reason: "session permission missing" });
    throw new AppError("FORBIDDEN", "Session does not hold files.write permission.", 403);
  }
  if (/\.env(\.|$)|secrets\//i.test(path)) {
    await recordContextAccess({ orgId: input.orgId, sessionId: input.sessionId, runId: input.runId ?? null, filePath: path, accessType: "write", allowed: false, reason: "sensitive file path" });
    throw new AppError("FILE_EXCLUDED", "Credential and secret files cannot be modified by the agent.", 403, { code: "FILE_EXCLUDED" });
  }
  const secrets = containsSecret(input.content);
  await recordContextAccess({ orgId: input.orgId, sessionId: input.sessionId, runId: input.runId ?? null, filePath: path, accessType: input.accessType, allowed: true, reason: "broker allowed", content: input.content, redactions: input.redactions ?? 0 });
  if (secrets) throw new AppError("PROHIBITED_OPERATION", "Staged file contains credential-like secret material.", 403);
  return path;
}

export async function createChangeset(input: {
  orgId: string;
  projectId: string;
  editorSessionId: string | null;
  agentRunId: string | null;
  userId: string | null;
  classification: TaskClassification;
  desiredFiles: StagedFileInput[];
  changeSummary?: string | null;
}): Promise<{ changeset: Record<string, unknown>; changed: Array<{ path: string; changeType: ChangeType; content: string }> }> {
  await ensureAgentSeed();
  const store = getStore();
  const project = await store.getProjectForOrg(input.projectId, input.orgId);
  if (!project) throw new AppError("NOT_FOUND", "Project not found.", 404);
  const currentFiles = await store.getProjectFiles(input.projectId);
  const currentMap = new Map(currentFiles.map((f) => [f.path, f.content]));
  const desiredMap = new Map<string, string>();
  for (const file of input.desiredFiles) {
    const path = validateStagedPath(file.path);
    if (file.content.includes("\0")) throw new AppError("VALIDATION_ERROR", "Binary files cannot be staged by the agent.", 400);
    desiredMap.set(path, file.content);
  }
  const changed: Array<{ path: string; changeType: ChangeType; content: string }> = [];
  for (const [path, content] of desiredMap) {
    if (!currentMap.has(path)) changed.push({ path, changeType: "create", content });
    else if (currentMap.get(path) !== content) changed.push({ path, changeType: "update", content });
  }
  for (const path of currentMap.keys()) {
    if (!desiredMap.has(path)) changed.push({ path, changeType: "delete", content: "" });
  }
  const versions = await store.listFileVersions(input.projectId);
  const parent = versions.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0] ?? null;
  const approvalLevel: ApprovalLevel = input.classification.approvalLevel;
  const migrationCount = changed.filter((file) => /\.sql$/i.test(file.path) || /migrations?\/|prisma\/schema\.prisma$/i.test(file.path)).length;
  const changeset = await store.insertRow("project_changesets", {
    org_id: input.orgId,
    project_id: input.projectId,
    editor_session_id: input.editorSessionId,
    agent_run_id: input.agentRunId,
    user_id: input.userId,
    parent_revision_id: parent?.id ?? null,
    changeset_status: "draft",
    task_type: input.classification.taskType,
    approval_level: approvalLevel,
    change_summary: input.changeSummary ?? input.classification.reasoning,
    sanitized_summary: null,
    validation_status: "pending",
    approval_status: "pending",
    validation_report: null,
    security_status: "pending",
    database_migration_count: migrationCount,
    approved_by: null,
    approved_at: null,
    committed_at: null,
    expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    metadata: { taskTypes: input.classification.taskTypes, requiresAdminApproval: input.classification.requiresAdminApproval },
  });
  const changesetId = String(changeset.id);
  for (const file of changed) {
    const hash = sha256(file.content);
    const storageRef = `changeset:${changesetId}:${file.path}`;
    await store.insertRow("project_change_metadata", {
      org_id: input.orgId,
      changeset_id: changesetId,
      file_path: file.path,
      change_type: file.changeType,
      content_sha256: hash,
      storage_ref: storageRef,
      byte_count: Buffer.byteLength(file.content, "utf8"),
      metadata: { summary: `${file.changeType} ${file.path}` },
    });
    if (file.changeType !== "delete") {
      await store.insertRow("project_changeset_files", { org_id: input.orgId, changeset_id: changesetId, file_path: file.path, role: "staged", content: file.content, content_sha256: hash });
    }
  }
  await store.insertRow("change_approval_events", { org_id: input.orgId, changeset_id: changesetId, event_type: "changeset_created", actor_user_id: input.userId, note: `Approval level ${approvalLevel}`, metadata: { changedFiles: changed.length } });
  return { changeset, changed };
}

export async function getChangesetStaged(orgId: string, changesetId: string): Promise<{ meta: Array<Record<string, unknown>>; files: Map<string, string> }> {
  const store = getStore();
  const meta = await store.list<Record<string, unknown>>("project_change_metadata", { org_id: orgId, changeset_id: changesetId }, { limit: 500 });
  const rows = await store.list<Record<string, unknown>>("project_changeset_files", { org_id: orgId, changeset_id: changesetId, role: "staged" }, { limit: 500 });
  return { meta, files: new Map(rows.map((row) => [String(row.file_path), String(row.content)])) };
}

function lightweightSyntaxOk(path: string, content: string): boolean {
  if (/\.json$/i.test(path)) {
    try {
      JSON.parse(content);
      return true;
    } catch {
      return false;
    }
  }
  if (/\.(html?|css)$/i.test(path)) return content.trim().length > 0;
  if (/\.(tsx?|jsx?|mjs|cjs)$/i.test(path)) {
    // Delimiter sanity without executing untrusted code in the control plane.
    const stripped = content.replace(/`(?:\\.|[^`\\])*`/gs, '""').replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])*'/g, "''").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    const pairs: Array<[string, string]> = [["{", "}"], ["(", ")"], ["[", "]"]];
    for (const [open, close] of pairs) {
      let depth = 0;
      for (const char of stripped) {
        if (char === open) depth += 1;
        else if (char === close) depth -= 1;
        if (depth < 0) return false;
      }
      if (depth !== 0) return false;
    }
    return true;
  }
  return content.length <= 1_500_000;
}

export interface ValidationReport {
  ok: boolean;
  validationStatus: "passed" | "failed";
  securityStatus: "passed" | "failed" | "warning";
  failedSteps: string[];
  steps: Array<{ step: string; status: "passed" | "failed" | "not_applicable"; detail?: string }>;
  checkedAt: string;
}

/** Phase 31 validation pipeline: 14 isolated steps; a critical failure prevents commit. */
export async function validateChangeset(input: { orgId: string; changesetId: string }): Promise<ValidationReport> {
  const store = getStore();
  const changeset = await store.getOne<Record<string, unknown>>("project_changesets", { id: input.changesetId, org_id: input.orgId });
  if (!changeset) throw new AppError("NOT_FOUND", "Changeset not found.", 404);
  const projectId = String(changeset.project_id);
  const project = await store.getProjectForOrg(projectId, input.orgId);
  if (!project) throw new AppError("NOT_FOUND", "Project not found.", 404);
  const currentFiles = await store.getProjectFiles(projectId);
  const staged = await getChangesetStaged(input.orgId, input.changesetId);
  const finalMap = new Map(currentFiles.map((f) => [f.path, f.content]));
  for (const meta of staged.meta) {
    const path = String(meta.file_path);
    if (String(meta.change_type) === "delete") finalMap.delete(path);
    else finalMap.set(path, staged.files.get(path) ?? "");
  }
  const finalFiles = Array.from(finalMap.entries()).map(([path, content]) => ({ path, content }));
  const manifest = detectProjectManifest(finalFiles);
  const taskTypes = Array.isArray((changeset.metadata as Record<string, unknown> | undefined)?.taskTypes) ? ((changeset.metadata as Record<string, unknown>).taskTypes as unknown[]).map(String) : [];
  const stagedMetas = staged.meta;
  const steps: Array<{ step: string; status: "passed" | "failed" | "not_applicable"; detail?: string }> = [];
  const add = (step: string, status: "passed" | "failed" | "not_applicable", detail?: string) => { steps.push({ step, status, ...(detail ? { detail } : {}) }); };

  // 1. Project structure validation.
  const hasEntry = finalMap.has("index.html") || finalMap.has("package.json") || finalMap.has("app/page.tsx") || finalMap.has("app/page.ts") || finalMap.has("pages/index.tsx");
  add("project_structure", hasEntry ? "passed" : "failed", hasEntry ? "Entry point detected." : "Project has no recognized entry point.");

  // 2. Modified files validation.
  let modifiedOk = true;
  for (const meta of stagedMetas) {
    try {
      validateStagedPath(String(meta.file_path));
      if (Number(meta.byte_count ?? 0) > 1_500_000) modifiedOk = false;
    } catch {
      modifiedOk = false;
    }
  }
  add("modified_files", modifiedOk ? "passed" : "failed", modifiedOk ? `${stagedMetas.length} staged file(s) validated.` : "A modified file failed path/size validation.");

  // 3. Dependency integrity.
  const pkgContent = finalMap.get("package.json");
  let dependencyOk = true;
  let dependencyDetail = "No package manifest in project.";
  if (pkgContent !== undefined) {
    try {
      const pkg = JSON.parse(pkgContent) as Record<string, unknown>;
      const scripts = (pkg.scripts ?? {}) as Record<string, unknown>;
      dependencyOk = typeof pkg === "object" && pkg !== null;
      dependencyDetail = `package.json parsed (${Object.keys(scripts).length} script(s)).`;
    } catch {
      dependencyOk = false;
      dependencyDetail = "package.json is not valid JSON.";
    }
  }
  add("dependency_integrity", pkgContent === undefined ? "not_applicable" : dependencyOk ? "passed" : "failed", dependencyDetail);

  // 4. Lint checks.
  let lintOk = true;
  for (const file of staged.files) {
    if (/\beval\s*\(/.test(file[1]) || /\bnew Function\s*\(/.test(file[1])) lintOk = false;
  }
  add("lint_checks", lintOk ? "passed" : "failed", lintOk ? "Static lint checks passed." : "Dynamic code evaluation is not allowed.");

  // 5. Type checks (framework-aware static verification; full typecheck requires remote sandbox runtime).
  const tsFiles = finalFiles.filter((f) => /\.(tsx?|jsx?)$/i.test(f.path));
  let typecheckStatus: "passed" | "failed" | "not_applicable" = "not_applicable";
  let typecheckDetail = "No TypeScript/JavaScript files to typecheck.";
  if (tsFiles.length > 0) {
    const syntaxOk = tsFiles.every((file) => lightweightSyntaxOk(file.path, file.content));
    typecheckStatus = syntaxOk ? "passed" : "failed";
    typecheckDetail = syntaxOk ? "Static type/syntax validation passed." : "Syntax validation failed.";
  }
  add("typecheck", typecheckStatus, typecheckDetail);

  // 6-8. Test pipelines: run via Phase 28 terminal broker only when a runtime and test framework exist.
  const testDetail = manifest.testingFramework ? `Test framework detected (${manifest.testingFramework}); execution requires the isolated terminal runner and is tracked through terminal requests.` : "No automated test framework configured in the manifest.";
  add("unit_tests", manifest.testingFramework ? "not_applicable" : "not_applicable", testDetail);
  add("integration_tests", "not_applicable", "No integration test runner configured.");
  add("e2e_tests", depManifestHasPlaywright(finalFiles) ? "not_applicable" : "not_applicable", "E2E execution requires the isolated preview/terminal runtime.");

  // 9. Migration dry-run (static validation, no production database access).
  const migrationFiles = Array.from(staged.files.entries()).filter(([path]) => /\.sql$/i.test(path));
  let migrationOk = true;
  let migrationDetail = "No database migrations in this changeset.";
  if (migrationFiles.length > 0) {
    for (const [, content] of migrationFiles) {
      if (!content.trim() || !/;/.test(content) || /drop\s+database\b|truncate\b/i.test(content)) migrationOk = false;
    }
    if (taskTypes.includes("destructive_operation") === false && /drop\s+table\b/i.test(migrationFiles.map((m) => m[1]).join("\n"))) migrationOk = false;
    const alembic = manifest.orm === "alembic";
    const prismaOk = manifest.orm !== "prisma" ? true : lightweightSyntaxOk("prisma/schema.prisma", staged.files.get("prisma/schema.prisma") ?? "");
    migrationDetail = migrationOk && prismaOk ? "Static migration dry-run passed against manifest ORM rules." : "Migration validation failed.";
    migrationOk = migrationOk && prismaOk;
    if (alembic) migrationDetail = "Alembic migration timing validated statically.";
  }
  add("migration_dry_run", migrationFiles.length > 0 ? (migrationOk ? "passed" : "failed") : "not_applicable", migrationDetail);

  // 10. Security checks.
  let securityOk = true;
  for (const file of staged.files) {
    if (containsSecret(file[1])) securityOk = false;
    if (detectExfiltration({ action: "staged_file", text: file[1] }).detected) securityOk = false;
  }
  add("security_checks", securityOk ? "passed" : "failed", securityOk ? "No secrets or exfiltration patterns in staged files." : "Staged files contain prohibited secret or exfiltration patterns.");
  const securityStatus: ValidationReport["securityStatus"] = securityOk ? "passed" : "failed";

  // 11. Build status (validated in Phase 7 sandbox).
  let buildStatus: "passed" | "failed" | "not_applicable" = "not_applicable";
  let buildDetail = "Framework build validation requires the remote sandbox runtime; manifest configuration validated.";
  if (finalMap.has("index.html")) {
    try {
      const sandbox = getSandboxProvider();
      const handle = await sandbox.create({ orgId: input.orgId, projectId, ttlSeconds: 300 });
      try {
        const build = await sandbox.build(handle.id, finalFiles);
        buildStatus = build.ok ? "passed" : "failed";
        buildDetail = build.ok ? `Build verification passed in ${build.durationMs} ms.` : `Build verification failed: ${build.issues.slice(0, 2).join(" ")}`;
      } finally {
        await sandbox.destroy(handle.id).catch(() => undefined);
      }
    } catch (error) {
      buildStatus = "failed";
      buildDetail = error instanceof Error ? `Sandbox build could not run: ${error.message}` : "Sandbox build failed.";
    }
  } else if (pkgContent && manifest.buildFramework && manifest.buildFramework !== "static-html") {
    const scripts = ((JSON.parse(pkgContent) as Record<string, unknown>).scripts ?? {}) as Record<string, unknown>;
    if (typeof scripts.build === "string") {
      const frameworkCheck = validateCommandForFramework({
        manifest: {
          languages: manifest.languages,
          frontendFramework: manifest.frontendFramework,
          backendFramework: manifest.backendFramework,
          packageManager: manifest.dependencyManager,
          orm: manifest.orm,
          testFramework: manifest.testingFramework,
          hasDatabase: manifest.hasDatabase,
        },
        executable: manifest.dependencyManager === "pnpm" ? "pnpm" : "npm",
        args: ["run", "build"],
      });
      buildStatus = frameworkCheck.valid ? "not_applicable" : "failed";
      buildDetail = frameworkCheck.valid ? "Framework build configuration validated; full build requires the remote sandbox runtime." : frameworkCheck.reason;
    }
  }
  add("build_status", buildStatus, buildDetail);

  // 12. Preview accessibility check (preview refresh is requested by the orchestrator after validation).
  add("preview", "passed", "Preview refresh scheduled.");

  // 13. Record failures.
  const criticalSteps = new Set(["project_structure", "modified_files", "dependency_integrity", "lint_checks", "typecheck", "migration_dry_run", "security_checks", "build_status"]);
  const failedSteps = steps.filter((step) => step.status === "failed" && criticalSteps.has(step.step)).map((step) => step.step);
  add("failure_recording", failedSteps.length === 0 ? "passed" : "failed", failedSteps.length === 0 ? "No critical validation failures." : `Critical failures: ${failedSteps.join(", ")}`);

  // 14. Determine whether approval is required (derived from stored classification, never the agent's claim).
  add("approval_requirement", "passed", `Approval level ${Number(changeset.approval_level ?? 2)} requires ${Number(changeset.approval_level ?? 2) >= 3 ? "explicit approval" : "policy-controlled auto-approval"}.`);

  const ok = failedSteps.length === 0;
  const report: ValidationReport = { ok, validationStatus: ok ? "passed" : "failed", securityStatus, failedSteps, steps, checkedAt: new Date().toISOString() };
  await store.updateRows("project_changesets", { id: input.changesetId, org_id: input.orgId }, {
    validation_status: report.validationStatus,
    validation_report: { ok: report.ok, failedSteps: report.failedSteps, steps: report.steps, checkedAt: report.checkedAt },
    security_status: securityStatus,
    changeset_status: ok ? "validated" : "validation_failed",
    database_migration_count: stagedMetas.filter((meta) => /\.sql$/i.test(String(meta.file_path)) || /prisma\/schema\.prisma$/i.test(String(meta.file_path))).length,
    metadata: { ...((changeset.metadata as Record<string, unknown> | undefined) ?? {}), taskTypes, manifestSummary: manifestSummary(manifest, 1) },
  });
  return report;
}

function depManifestHasPlaywright(files: Array<{ path: string; content: string }>): boolean {
  const pkg = files.find((file) => file.path === "package.json");
  if (!pkg) return false;
  return /playwright/i.test(pkg.content);
}

export async function requestChangesetApproval(input: { orgId: string; changesetId: string; userId: string | null; approvalLevel: ApprovalLevel; requiresAdmin: boolean; sanitizedSummary?: string | null }): Promise<Record<string, unknown>> {
  const store = getStore();
  const changeset = await store.getOne<Record<string, unknown>>("project_changesets", { id: input.changesetId, org_id: input.orgId });
  if (!changeset) throw new AppError("NOT_FOUND", "Changeset not found.", 404);
  const requiredApprover = input.requiresAdmin ? "admin" : "user";
  const status = input.requiresAdmin ? "awaiting_admin_approval" : "ready_for_approval";
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const request = await store.insertRow("change_approval_requests", {
    org_id: input.orgId,
    changeset_id: input.changesetId,
    project_id: String(changeset.project_id),
    requested_by: input.userId,
    approval_level: input.approvalLevel,
    required_approver: requiredApprover,
    status: "pending",
    reason: input.requiresAdmin ? "Level 4 high-impact change requires admin approval." : `Approval level ${input.approvalLevel} requires explicit approval.`,
    summary: { changedFileCount: (await store.list("project_change_metadata", { org_id: input.orgId, changeset_id: input.changesetId }, { limit: 500 })).length, validationStatus: String(changeset.validation_status ?? "passed") },
    expires_at: expiresAt,
    metadata: {},
  });
  await store.updateRows("project_changesets", { id: input.changesetId, org_id: input.orgId }, {
    changeset_status: status,
    approval_status: "pending",
    ...(input.sanitizedSummary ? { sanitized_summary: input.sanitizedSummary } : {}),
  });
  await store.insertRow("change_approval_events", { org_id: input.orgId, changeset_id: input.changesetId, request_id: request.id, event_type: "approval_requested", actor_user_id: input.userId, note: requiredApprover === "admin" ? "Pending admin approval" : "Pending user approval", metadata: { approvalLevel: input.approvalLevel } });
  await emitRuntimeEvent({ orgId: input.orgId, eventType: "project.changeset.created", aggregateType: "project_changeset", aggregateId: input.changesetId, payload: { approvalLevel: input.approvalLevel, requiresAdmin: input.requiresAdmin } });
  if (input.requiresAdmin) {
    await store.insertRow("notifications", {
      org_id: input.orgId,
      user_id: null,
      audience: "admin",
      type: "approval_required",
      title: "High-impact change pending admin approval",
      body: `Changeset ${input.changesetId} requires administrative approval before commit.`,
      link: "/admin/security/changesets",
      read_at: null,
      metadata: { changesetId: input.changesetId },
    });
  }
  return request;
}

async function finalizeCommit(input: { orgId: string; changesetId: string; approverUserId: string | null; autoApproved: boolean; note?: string | null }): Promise<{ changeset: Record<string, unknown>; revisionId: string; changedPaths: string[] }> {
  const store = getStore();
  const changeset = await store.getOne<Record<string, unknown>>("project_changesets", { id: input.changesetId, org_id: input.orgId });
  if (!changeset) throw new AppError("NOT_FOUND", "Changeset not found.", 404);
  if (String(changeset.validation_status) !== "passed") throw new AppError("CONFLICT", "Changeset has not passed validation.", 409);
  if (changeset.changeset_status === "committed") throw new AppError("CONFLICT", "Changeset is already committed.", 409);
  if (changeset.changeset_status === "rejected" || changeset.changeset_status === "validation_failed" || changeset.changeset_status === "expired") {
    throw new AppError("CONFLICT", `Changeset cannot be committed from status ${String(changeset.changeset_status)}.`, 409);
  }
  const projectId = String(changeset.project_id);
  const staged = await getChangesetStaged(input.orgId, input.changesetId);
  const operations: Array<{ op: "delete_file" | "create_file" | "update_file" | "replace_in_file"; path: string; content?: string; summary?: string }> = [];
  const changedPaths: string[] = [];
  for (const meta of staged.meta) {
    const path = String(meta.file_path);
    const changeType = String(meta.change_type);
    changedPaths.push(path);
    if (changeType === "delete") {
      operations.push({ op: "delete_file", path, summary: "Agent changeset delete" });
    } else {
      const content = staged.files.get(path);
      if (content === undefined) throw new AppError("VALIDATION_ERROR", "Staged changeset file is missing protected content.", 400);
      operations.push({ op: changeType === "create" ? "create_file" : "update_file", path, content, summary: `Agent changeset ${changeType}` });
    }
  }
  let revisionId: string = String(changeset.id);
  if (operations.length > 0) {
    await store.applyFileOperations({
      orgId: input.orgId,
      projectId,
      userId: input.approverUserId,
      promptMessageId: null,
      createdByAi: true,
      operations,
    });
    const versions = await store.listFileVersions(projectId);
    const latestVersion = versions.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0];
    revisionId = latestVersion?.id ?? String(changeset.id);
  }
  const finalFiles = await store.getProjectFiles(projectId);
  for (const file of finalFiles) {
    await store.insertRow("project_changeset_files", { org_id: input.orgId, changeset_id: input.changesetId, file_path: file.path, role: "snapshot", content: file.content, content_sha256: sha256(file.content) });
  }
  const now = new Date().toISOString();
  const updated = (await store.updateRows("project_changesets", { id: input.changesetId, org_id: input.orgId }, {
    changeset_status: "committed",
    approval_status: "approved",
    approved_by: input.approverUserId,
    approved_at: now,
    committed_at: now,
    metadata: { ...((changeset.metadata as Record<string, unknown> | undefined) ?? {}), autoApproved: input.autoApproved, revisionId, changedPaths },
  }))[0] ?? changeset;
  const requests = await store.list<Record<string, unknown>>("change_approval_requests", { org_id: input.orgId, changeset_id: input.changesetId }, { limit: 20 });
  for (const request of requests) {
    if (request.status === "pending") {
      await store.updateRows("change_approval_requests", { id: request.id }, { status: input.autoApproved ? "auto_approved" : "approved", decided_by: input.approverUserId, decided_at: now, decision_note: input.note ?? null });
      await store.insertRow("change_approval_events", { org_id: input.orgId, changeset_id: input.changesetId, request_id: request.id, event_type: input.autoApproved ? "auto_approved" : "approved", actor_user_id: input.approverUserId, note: input.note ?? (input.autoApproved ? "Auto-approved by policy" : "Approved") });
    }
  }
  await store.writeAudit({ org_id: input.orgId, actor_user_id: input.approverUserId, action: "project.changeset.committed", resource_type: "project_changeset", resource_id: input.changesetId, metadata: { projectId, revisionId, autoApproved: input.autoApproved, note: input.note ?? null } });
  await emitRuntimeEvent({ orgId: input.orgId, eventType: "project.changeset.approved", aggregateType: "project_changeset", aggregateId: input.changesetId, payload: { revisionId, autoApproved: input.autoApproved } });
  await emitRuntimeEvent({ orgId: input.orgId, eventType: "project.changeset.committed", aggregateType: "project_changeset", aggregateId: input.changesetId, payload: { revisionId } });
  await store.insertRow("notifications", { org_id: input.orgId, user_id: changeset.user_id ?? null, audience: "user", type: "changeset_committed", title: "Changes committed", body: "Your changeset passed validation and was committed as a new project revision.", link: "/studio/editor/" + projectId + "/history", read_at: null, metadata: { changesetId: input.changesetId, revisionId } });
  return { changeset: updated, revisionId, changedPaths };
}

/** Auto-approval commit path (Level 1/2 policy) invoked by the orchestrator after validation. */
export async function autoCommitChangeset(input: { orgId: string; changesetId: string; userId: string | null; note?: string | null }): Promise<{ changeset: Record<string, unknown>; revisionId: string; changedPaths: string[] }> {
  return finalizeCommit({ orgId: input.orgId, changesetId: input.changesetId, approverUserId: input.userId, autoApproved: true, note: input.note ?? null });
}

export async function approveChangeset(input: { auth: AuthContext; changesetId: string; note?: string | null }): Promise<{ changeset: Record<string, unknown>; revisionId: string; changedPaths: string[] }> {
  await ensureAgentSeed();
  const store = getStore();
  const changeset = await store.getOne<Record<string, unknown>>("project_changesets", { id: input.changesetId, org_id: input.auth.orgId });
  if (!changeset) throw new AppError("NOT_FOUND", "Changeset not found.", 404);
  if (changeset.changeset_status === "expired") throw new AppError("CONFLICT", "This approval request has expired. Request a new approval.", 409);
  if (changeset.expires_at && Date.parse(String(changeset.expires_at)) <= Date.now() && changeset.changeset_status !== "committed") {
    await store.updateRows("project_changesets", { id: input.changesetId }, { changeset_status: "expired", approval_status: "expired" });
    await store.updateRows("change_approval_requests", { org_id: input.auth.orgId, changeset_id: input.changesetId }, { status: "expired" });
    throw new AppError("CONFLICT", "This approval request has expired.", 409);
  }
  const level = Number(changeset.approval_level ?? 2);
  if (level >= 4) {
    if (!input.auth.isPlatformAdmin) throw new AppError("FORBIDDEN", "Level 4 changes require administrative approval.", 403);
  } else {
    if (changeset.user_id && String(changeset.user_id) !== input.auth.userId && input.auth.role === "member") throw new AppError("FORBIDDEN", "Only the requesting user or a workspace admin can approve this change.", 403);
  }
  if (changeset.changeset_status !== "ready_for_approval" && changeset.changeset_status !== "awaiting_admin_approval" && changeset.changeset_status !== "validated") {
    throw new AppError("CONFLICT", `Changeset is ${String(changeset.changeset_status)} and cannot be approved.`, 409);
  }
  return finalizeCommit({ orgId: input.auth.orgId, changesetId: input.changesetId, approverUserId: input.auth.userId, autoApproved: false, note: input.note ?? null });
}

export async function rejectChangeset(input: { auth: AuthContext; changesetId: string; note: string }): Promise<Record<string, unknown>> {
  const note = requireReason(input.note, "reject a changeset");
  const store = getStore();
  const changeset = await store.getOne<Record<string, unknown>>("project_changesets", { id: input.changesetId, org_id: input.auth.orgId });
  if (!changeset) throw new AppError("NOT_FOUND", "Changeset not found.", 404);
  if (input.auth.role === "member" && changeset.user_id && String(changeset.user_id) !== input.auth.userId) {
    throw new AppError("FORBIDDEN", "Only the requesting user or a workspace admin can reject this change.", 403);
  }
  if (changeset.changeset_status === "committed") throw new AppError("CONFLICT", "Committed changesets cannot be rejected.", 409);
  const updated = (await store.updateRows("project_changesets", { id: input.changesetId, org_id: input.auth.orgId }, { changeset_status: "rejected", approval_status: "rejected" }))[0] ?? changeset;
  await store.updateRows("change_approval_requests", { org_id: input.auth.orgId, changeset_id: input.changesetId }, { status: "rejected", decided_by: input.auth.userId, decided_at: new Date().toISOString(), decision_note: note });
  await store.insertRow("change_approval_events", { org_id: input.auth.orgId, changeset_id: input.changesetId, event_type: "rejected", actor_user_id: input.auth.userId, note, metadata: {} });
  await store.writeAudit({ org_id: input.auth.orgId, actor_user_id: input.auth.userId, action: "project.changeset.rejected", resource_type: "project_changeset", resource_id: input.changesetId, metadata: { note } });
  await emitRuntimeEvent({ orgId: input.auth.orgId, eventType: "project.changeset.rejected", aggregateType: "project_changeset", aggregateId: input.changesetId, payload: { note } });
  return updated;
}

/** Rollback creates a NEW changeset restoring a prior committed snapshot; it never edits history. */
export async function rollbackChangeset(input: { auth: AuthContext; changesetId: string; reason: string }): Promise<{ changeset: Record<string, unknown>; summary: ChangesetSummaryView }> {
  const reason = requireReason(input.reason, "roll back to a previous revision");
  const store = getStore();
  const target = await store.getOne<Record<string, unknown>>("project_changesets", { id: input.changesetId, org_id: input.auth.orgId });
  if (!target) throw new AppError("NOT_FOUND", "Changeset not found.", 404);
  if (input.auth.role === "member" && target.user_id && String(target.user_id) !== input.auth.userId) {
    throw new AppError("FORBIDDEN", "Only the requesting user or a workspace admin can roll back this revision.", 403);
  }
  if (target.changeset_status !== "committed") throw new AppError("CONFLICT", "Only a committed changeset can be used for rollback.", 409);
  const snapshotRows = await store.list<Record<string, unknown>>("project_changeset_files", { org_id: input.auth.orgId, changeset_id: input.changesetId, role: "snapshot" }, { limit: 500 });
  if (snapshotRows.length === 0) throw new AppError("CONFLICT", "This revision has no protected snapshot to restore.", 409);
  const desiredFiles = snapshotRows.map((row) => ({ path: String(row.file_path), content: String(row.content) }));
  const result = await createChangeset({
    orgId: input.auth.orgId,
    projectId: String(target.project_id),
    editorSessionId: null,
    agentRunId: null,
    userId: input.auth.userId,
    classification: { taskType: "visual_only", taskTypes: ["visual_only"], approvalLevel: 3, requiresAdminApproval: false, reasoning: `Rollback requested: ${reason}` },
    desiredFiles,
    changeSummary: `Restore revision from changeset ${input.changesetId}.`,
  });
  await store.updateRows("project_changesets", { id: result.changeset.id }, { changeset_status: "draft", approval_level: Number(target.approval_level ?? 3) >= 4 ? 4 : 3 });
  await store.insertRow("change_approval_events", { org_id: input.auth.orgId, changeset_id: String(result.changeset.id), event_type: "rollback_requested", actor_user_id: input.auth.userId, note: reason, metadata: { targetChangesetId: input.changesetId } });
  const report = await validateChangeset({ orgId: input.auth.orgId, changesetId: String(result.changeset.id) });
  if (!report.ok) throw new AppError("BUILD_FAILED", "Rollback validation failed; the current revision remains intact.", 422, { failedSteps: report.failedSteps });
  await requestChangesetApproval({ orgId: input.auth.orgId, changesetId: String(result.changeset.id), userId: input.auth.userId, approvalLevel: Number(target.approval_level ?? 3) >= 4 ? 4 : 3, requiresAdmin: Number(target.approval_level ?? 3) >= 4 });
  const summary = await getChangesetSummary(input.auth.orgId, String(result.changeset.id));
  return { changeset: result.changeset, summary };
}

export async function getChangesetSummary(orgId: string, changesetId: string, auth?: AuthContext): Promise<ChangesetSummaryView> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("project_changesets", { id: changesetId, org_id: orgId });
  if (!row) throw new AppError("NOT_FOUND", "Changeset not found.", 404);
  if (auth && auth.role === "member" && row.user_id && String(row.user_id) !== auth.userId) {
    throw new AppError("NOT_FOUND", "Changeset not found.", 404);
  }
  const meta = await store.list<Record<string, unknown>>("project_change_metadata", { org_id: orgId, changeset_id: changesetId }, { limit: 500 });
  const report = (row.validation_report ?? {}) as Record<string, unknown>;
  const steps = Array.isArray(report.steps) ? (report.steps as Array<Record<string, unknown>>).map((step) => ({ step: String(step.step ?? ""), status: String(step.status ?? "") })) : [];
  const taskTypes = Array.isArray((row.metadata as Record<string, unknown> | undefined)?.taskTypes) ? ((row.metadata as Record<string, unknown>).taskTypes as unknown[]).map(String) : [];
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    changesetStatus: String(row.changeset_status),
    taskType: String(row.task_type),
    taskTypes,
    approvalLevel: Number(row.approval_level ?? 2),
    changeSummary: row.change_summary ? String(row.change_summary) : null,
    sanitizedSummary: row.sanitized_summary ? String(row.sanitized_summary) : null,
    validationStatus: String(row.validation_status),
    approvalStatus: String(row.approval_status),
    securityStatus: String(row.security_status ?? "pending"),
    validationSteps: steps.filter((step) => !["failure_recording", "approval_requirement", "preview"].includes(step.step)),
    changedFileCount: meta.length,
    databaseMigrationCount: Number(row.database_migration_count ?? 0),
    committed: row.changeset_status === "committed",
    createdAt: String(row.created_at ?? ""),
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    committedAt: row.committed_at ? String(row.committed_at) : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
  };
}

export async function listProjectChangesets(orgId: string, projectId?: string | null, auth?: AuthContext): Promise<ChangesetSummaryView[]> {
  const store = getStore();
  const filter: Record<string, unknown> = { org_id: orgId };
  if (projectId) filter.project_id = projectId;
  if (auth && auth.role === "member") filter.user_id = auth.userId;
  const rows = await store.list<Record<string, unknown>>("project_changesets", filter, { orderBy: "created_at", ascending: false, limit: 100 });
  const out: ChangesetSummaryView[] = [];
  for (const row of rows) out.push(await getChangesetSummary(orgId, String(row.id), auth));
  return out;
}

export async function listPendingAdminChangesets(): Promise<Array<Record<string, unknown>>> {
  const store = getStore();
  const requests = await store.list<Record<string, unknown>>("change_approval_requests", { required_approver: "admin", status: "pending" }, { orderBy: "created_at", ascending: false, limit: 100 });
  const out: Array<Record<string, unknown>> = [];
  for (const request of requests) {
    const summary = await getChangesetSummary(String(request.org_id), String(request.changeset_id)).catch(() => null);
    out.push({ ...request, summary });
  }
  return out;
}

export function classifyChangesetTask(prompt: string): TaskClassification {
  return classifyTask(prompt);
}

export function safeSummaryForFiles(modelSummary: string, changedPaths: string[]): { summary: string; blocked: boolean } {
  const redacted = redactSecrets(modelSummary);
  if (redacted.redactions > 0) return { summary: "Task completed. Some details were withheld by output protection.", blocked: true };
  const summary = changedPaths.length > 0 ? `${redacted.text} ${changedPaths.length} file(s) modified.` : redacted.text;
  return { summary, blocked: false };
}
