import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdirSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { connectorsVault } from "./vault-bridge";
import { getStore, nowIso } from "@getlayers/db";
import { readEnv } from "@getlayers/shared/env";
import { AppError, type AuthContext, validateProjectPath } from "@getlayers/shared";
import { requireEditorProject } from "./access";

export type DatabaseProvider = "postgresql" | "supabase" | "mysql" | "mongodb" | "sqlite";

export interface DatabaseConnectionView {
  id: string;
  projectId: string;
  name: string;
  provider: DatabaseProvider;
  environment: "development" | "test" | "preview";
  connectionMetadata: Record<string, unknown>;
  credentialFingerprint: string;
  status: string;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DatabaseMigrationView {
  id: string;
  name: string;
  filename: string;
  sqlHash: string;
  status: "pending" | "applied" | "failed";
  error: string | null;
  appliedAt: string | null;
  createdAt: string;
}

interface SqliteStatement {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface SqliteModule {
  DatabaseSync: new (path: string) => SqliteDatabase;
}

function loadSqlite(): SqliteModule {
  const getter = (process as NodeJS.Process & { getBuiltinModule?: (name: string) => unknown }).getBuiltinModule;
  if (typeof getter === "function") {
    const mod = getter("node:sqlite");
    if (mod && typeof mod === "object" && "DatabaseSync" in mod) return mod as SqliteModule;
  }
  throw new AppError("DB_NOT_CONFIGURED", "The workspace-isolated SQLite runtime is unavailable in this Node environment.", 503, { code: "DB_NOT_CONFIGURED" });
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function workspaceNamespace(orgId: string, projectId: string): string {
  return `ws_${sha256(`${orgId}:${projectId}`).slice(0, 16)}`;
}

function sqliteFileFor(orgId: string, projectId: string): string {
  const configured = readEnv("EDITOR_DATABASE_DIR");
  const baseDir = configured ? resolve(configured) : resolve(process.cwd(), ".data", "editor-databases");
  const orgDir = resolve(baseDir, `org_${sha256(orgId).slice(0, 12)}`);
  // Directory and filename are derived from hashes only; no user-controlled path segments.
  mkdirSync(orgDir, { recursive: true, mode: 0o700 });
  return resolve(orgDir, `${sha256(projectId).slice(0, 24)}.sqlite`);
}

function withSqlite<T>(orgId: string, projectId: string, fn: (db: SqliteDatabase, namespace: string) => T): T {
  const sqlite = loadSqlite();
  const db = new sqlite.DatabaseSync(sqliteFileFor(orgId, projectId));
  try {
    db.exec("PRAGMA foreign_keys = ON");
    const namespace = workspaceNamespace(orgId, projectId);
    return fn(db, namespace);
  } finally {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n\r]*/g, " ")
    .trim();
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: "'" | '"' | "`" | null = null;
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i]!;
    if (quote) {
      current += char;
      if (char === quote) {
        if (sql[i + 1] === quote) {
          current += sql[i + 1];
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      current += char;
      continue;
    }
    if (char === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

const ALLOWED_MIGRATION_HEAD = /^(create|alter|insert|update|delete|comment|drop\s+index)\b/i;

/** Validates SQL before running it in the isolated workspace database. */
export function validateMigrationSql(sqlInput: string): { sql: string; statements: string[] } {
  const sql = String(sqlInput ?? "");
  if (!sql.trim()) throw new AppError("VALIDATION_ERROR", "Migration SQL is required.", 400);
  if (Buffer.byteLength(sql, "utf8") > 200_000) throw new AppError("VALIDATION_ERROR", "Migration SQL exceeds 200 KB.", 400);
  if (sql.includes("\u0000")) throw new AppError("VALIDATION_ERROR", "Migration SQL contains invalid bytes.", 400);
  const stripped = stripSqlComments(sql);
  if (!stripped) throw new AppError("VALIDATION_ERROR", "Migration SQL is empty after removing comments.", 400);
  if (/\b(attach|detach|pragma|vacuum|load_extension|readfile|writefile|edit)\b/i.test(stripped)) {
    throw new AppError("FORBIDDEN", "This SQL operation is not allowed in workspace migrations.", 403, { code: "SQL_OPERATION_DENIED" });
  }
  if (/\b(drop\s+(table|database|schema|view|trigger)|truncate|alter\s+table\s+\S+\s+drop\s+column)\b/i.test(stripped)) {
    throw new AppError("FORBIDDEN", "Destructive DDL is blocked in workspace migrations.", 403, { code: "DESTRUCTIVE_SQL_DENIED" });
  }
  if (/\b(create\s+(extension|role|user|function)|grant|revoke|copy|xp_cmdshell|into\s+outfile|pg_read_file|pg_write_file|lo_import|lo_export)\b/i.test(stripped)) {
    throw new AppError("FORBIDDEN", "Administrative or file-system SQL operations are not allowed.", 403, { code: "SQL_OPERATION_DENIED" });
  }
  const statements = splitSqlStatements(stripped);
  if (statements.length === 0) throw new AppError("VALIDATION_ERROR", "Migration SQL has no executable statements.", 400);
  if (statements.length > 50) throw new AppError("VALIDATION_ERROR", "Migration may contain at most 50 statements.", 400);
  for (const statement of statements) {
    if (!ALLOWED_MIGRATION_HEAD.test(statement)) {
      throw new AppError("FORBIDDEN", "Migration contains an unsupported SQL statement.", 403, { code: "SQL_OPERATION_DENIED" });
    }
  }
  return { sql, statements };
}

/** Resets ONLY the isolated workspace SQLite database. Requires explicit approval in the harness. */
export async function resetWorkspaceDatabase(auth: AuthContext, projectIdInput: string): Promise<{ namespace: string; reset: boolean; clearedMigrations: number }> {
  const { project } = await requireEditorProject(auth, projectIdInput);
  const file = sqliteFileFor(auth.orgId, project.id);
  rmSync(file, { force: true });
  const store = getStore();
  const existing = await store.list<Record<string, unknown>>("editor_database_migrations", { org_id: auth.orgId, project_id: project.id }, { limit: 100 });
  await store.deleteRows("editor_database_migrations", { org_id: auth.orgId, project_id: project.id }).catch(() => 0);
  await store.writeAudit({
    org_id: auth.orgId,
    actor_user_id: auth.userId,
    action: "editor.database.reset",
    resource_type: "project",
    resource_id: project.id,
    metadata: { namespace: workspaceNamespace(auth.orgId, project.id), clearedMigrations: existing.length },
  });
  return { namespace: workspaceNamespace(auth.orgId, project.id), reset: true, clearedMigrations: existing.length };
}

export async function runWorkspaceMigration(input: {
  auth: AuthContext;
  projectId: string;
  name: string;
  sql: string;
  writeFile?: boolean;
}): Promise<{ migration: DatabaseMigrationView; applied: boolean; namespace: string; statements: number; migrationFile: string }> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const name = String(input.name ?? "").trim().replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) || "migration";
  const validated = validateMigrationSql(input.sql);
  const store = getStore();
  const namespace = workspaceNamespace(input.auth.orgId, project.id);
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const filename = `db/migrations/${timestamp}_${name}.sql`;
  const header = `-- workspace: ${namespace}\n-- project: ${project.id}\n-- migration: ${name}\n`;
  const fileContent = `${header}${validated.sql.trim()}\n`;
  const sqlHash = sha256(validated.sql.trim());
  const id = randomUUID();
  let applied = false;
  let errorMessage: string | null = null;
  try {
    withSqlite(input.auth.orgId, project.id, (db, ns) => {
      db.exec(`create table if not exists _editor_migrations (id text primary key, name text not null, sql_hash text not null, applied_at text not null)`);
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec(validated.sql);
        const stmt = db.prepare("insert or replace into _editor_migrations (id, name, sql_hash, applied_at) values (?, ?, ?, ?)");
        stmt.run(id, `${ns}:${name}`, sqlHash, nowIso());
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
    applied = true;
  } catch (error) {
    errorMessage = error instanceof Error ? error.message.slice(0, 400) : "Migration execution failed.";
    if (/not authorized|denied|prohibited|syntax error/i.test(errorMessage)) {
      // Keep failure details bounded and free of secret values.
      errorMessage = errorMessage.slice(0, 300);
    }
  }
  let migrationFile = filename;
  if (input.writeFile !== false) {
    const applyFile = async (op: "create_file" | "update_file") => {
      await store.applyFileOperations({
        orgId: input.auth.orgId,
        projectId: project.id,
        userId: input.auth.userId,
        promptMessageId: null,
        createdByAi: false,
        operations: [{ op, path: validateProjectPath(filename), content: fileContent, summary: `Database migration ${name}` }],
      });
    };
    const existing = await store.getOne<Record<string, unknown>>("project_files", { project_id: project.id, path: filename });
    try {
      await applyFile(existing ? "update_file" : "create_file");
    } catch (error) {
      migrationFile = "";
      void error;
    }
  }
  const row = await store.insertRow("editor_database_migrations", {
    id,
    org_id: input.auth.orgId,
    project_id: project.id,
    user_id: input.auth.userId,
    name,
    filename,
    sql_hash: sqlHash,
    status: applied ? "applied" : "failed",
    error: errorMessage,
    applied_at: applied ? nowIso() : null,
    metadata: { namespace, statements: validated.statements.length, migrationFile, sqlBytes: Buffer.byteLength(validated.sql, "utf8") },
    updated_at: nowIso(),
  });
  await store.writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: applied ? "editor.database.migration_applied" : "editor.database.migration_failed",
    resource_type: "project",
    resource_id: project.id,
    metadata: { name, filename, sqlHash, namespace, statements: validated.statements.length, error: errorMessage?.slice(0, 200) ?? null },
  });
  return {
    migration: {
      id: String(row.id),
      name,
      filename,
      sqlHash,
      status: applied ? "applied" : "failed",
      error: errorMessage,
      appliedAt: applied ? nowIso() : null,
      createdAt: String(row.created_at ?? nowIso()),
    },
    applied,
    namespace,
    statements: validated.statements.length,
    migrationFile,
  };
}

export async function listWorkspaceMigrations(auth: AuthContext, projectId: string): Promise<DatabaseMigrationView[]> {
  const { project } = await requireEditorProject(auth, projectId);
  const rows = await getStore().list<Record<string, unknown>>("editor_database_migrations", { org_id: auth.orgId, project_id: project.id }, { orderBy: "created_at", ascending: false, limit: 100 });
  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.name ?? ""),
    filename: String(row.filename ?? ""),
    sqlHash: String(row.sql_hash ?? ""),
    status: row.status === "applied" || row.status === "failed" ? row.status : "pending",
    error: typeof row.error === "string" ? row.error : null,
    appliedAt: typeof row.applied_at === "string" ? row.applied_at : null,
    createdAt: String(row.created_at ?? ""),
  }));
}

export async function runWorkspaceQuery(input: {
  auth: AuthContext;
  projectId: string;
  sql: string;
  params?: unknown[];
  maxRows?: number;
}): Promise<{ namespace: string; columns: string[]; rows: Array<Record<string, unknown>>; rowCount: number; truncated: boolean; durationMs: number }> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const stripped = stripSqlComments(String(input.sql ?? ""));
  if (!stripped) throw new AppError("VALIDATION_ERROR", "Query SQL is required.", 400);
  if (stripped.length > 20_000) throw new AppError("VALIDATION_ERROR", "Query SQL is too long.", 400);
  if (!/^(select|with|explain)\b/i.test(stripped)) throw new AppError("FORBIDDEN", "Only read-only SELECT/EXPLAIN queries are allowed here.", 403, { code: "SQL_WRITE_DENIED" });
  if (splitSqlStatements(stripped).length !== 1) throw new AppError("VALIDATION_ERROR", "Only a single read-only statement is allowed.", 400);
  if (/\b(attach|detach|pragma|load_extension|writefile|readfile)\b/i.test(stripped)) throw new AppError("FORBIDDEN", "Unsupported SQL function for workspace queries.", 403, { code: "SQL_OPERATION_DENIED" });
  const params = Array.isArray(input.params) ? input.params.slice(0, 40).filter((value) => typeof value === "string" || typeof value === "number" || value === null) : [];
  const maxRows = Number.isFinite(Number(input.maxRows)) ? Math.max(1, Math.min(200, Math.trunc(Number(input.maxRows)))) : 100;
  const started = Date.now();
  const result = withSqlite(input.auth.orgId, project.id, (db, namespace) => {
    const stmt = db.prepare(stripped);
    const all = stmt.all(...params);
    const truncated = all.length > maxRows;
    return { namespace, rows: all.slice(0, maxRows), columns: all[0] ? Object.keys(all[0]) : [], truncated };
  });
  const durationMs = Date.now() - started;
  await getStore().insertRow("editor_performance_metrics", {
    org_id: input.auth.orgId,
    project_id: project.id,
    metric_key: "database.query",
    metric_value: durationMs,
    unit: "ms",
    metadata: { rowCount: result.rows.length, truncated: result.truncated, namespace: result.namespace },
  });
  return { namespace: result.namespace, columns: result.columns, rows: result.rows, rowCount: result.rows.length, truncated: result.truncated, durationMs };
}

// ---------------------------------------------------------------------------
// Workspace-scoped external database connections (credentials encrypted at rest)
// ---------------------------------------------------------------------------

const PROVIDERS = new Set<DatabaseProvider>(["postgresql", "supabase", "mysql", "mongodb", "sqlite"]);
const ENVIRONMENTS = new Set(["development", "test", "preview"]);
const FORBIDDEN_METADATA_KEYS = /(password|secret|token|credential|api[_-]?key|connection[_-]?string|dsn|auth)/i;

function vault() {
  return connectorsVault();
}

function sanitizeConnectionMetadata(input: Record<string, unknown> | undefined): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  if (!input) return metadata;
  for (const [key, value] of Object.entries(input)) {
    if (FORBIDDEN_METADATA_KEYS.test(key)) throw new AppError("VALIDATION_ERROR", `Connection metadata must not contain secret field "${key}".`, 400);
    if (!/^(host|port|database|schema|ssl|sslmode|namespace|region|pooler|projectRef|description)$/i.test(key)) continue;
    if (typeof value === "string") metadata[key] = value.slice(0, 300);
    else if (typeof value === "number" || typeof value === "boolean") metadata[key] = value;
  }
  if (typeof metadata.host === "string" && metadata.host) {
    const host = metadata.host.toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(host) || host.length > 253) throw new AppError("VALIDATION_ERROR", "Connection host is invalid.", 400);
    if (host === "localhost" || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.|169\.254\.|0\.)/.test(host) || host.endsWith(".local") || host.endsWith(".internal")) {
      throw new AppError("FORBIDDEN", "Local, private-network and metadata database hosts are not allowed.", 403, { code: "DB_HOST_DENIED" });
    }
  }
  if (metadata.port !== undefined) {
    const port = Number(metadata.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AppError("VALIDATION_ERROR", "Connection port is invalid.", 400);
    metadata.port = port;
  }
  return metadata;
}

function connectionView(row: Record<string, unknown>): DatabaseConnectionView {
  const metadata = row.connection_metadata && typeof row.connection_metadata === "object" && !Array.isArray(row.connection_metadata) ? (row.connection_metadata as Record<string, unknown>) : {};
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name ?? ""),
    provider: (PROVIDERS.has(row.provider as DatabaseProvider) ? row.provider : "postgresql") as DatabaseProvider,
    environment: (ENVIRONMENTS.has(String(row.environment)) ? row.environment : "development") as DatabaseConnectionView["environment"],
    connectionMetadata: metadata,
    credentialFingerprint: String(row.credential_fingerprint ?? ""),
    status: String(row.status ?? "configured"),
    lastCheckedAt: typeof row.last_checked_at === "string" ? row.last_checked_at : null,
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? row.created_at ?? ""),
  };
}

function aadFor(orgId: string, projectId: string, connectionId: string): string {
  return `${orgId}:${projectId}:${connectionId}`;
}

export async function createDatabaseConnection(input: {
  auth: AuthContext;
  projectId: string;
  name: string;
  provider: string;
  environment?: string;
  connectionMetadata?: Record<string, unknown>;
  credentials: string;
}): Promise<DatabaseConnectionView> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const provider = String(input.provider ?? "").toLowerCase() as DatabaseProvider;
  if (!PROVIDERS.has(provider)) throw new AppError("VALIDATION_ERROR", "Unsupported database provider.", 400);
  const environment = String(input.environment ?? "development") as DatabaseConnectionView["environment"];
  if (!ENVIRONMENTS.has(environment)) throw new AppError("VALIDATION_ERROR", "Unsupported database environment.", 400);
  const name = String(input.name ?? "").trim().slice(0, 100);
  if (name.length < 2) throw new AppError("VALIDATION_ERROR", "Connection name is required.", 400);
  const credentials = String(input.credentials ?? "").trim();
  if (credentials.length < 1 || credentials.length > 4000) throw new AppError("VALIDATION_ERROR", "Database credentials are required.", 400);
  const metadata = sanitizeConnectionMetadata(input.connectionMetadata);
  const id = randomUUID();
  const encrypted = vault().encrypt(credentials, aadFor(input.auth.orgId, project.id, id));
  const fingerprint = sha256(credentials).slice(0, 16);
  const row = await getStore().insertRow("project_database_connections", {
    id,
    org_id: input.auth.orgId,
    project_id: project.id,
    user_id: input.auth.userId,
    name,
    provider,
    environment,
    connection_metadata: { ...metadata, namespace: workspaceNamespace(input.auth.orgId, project.id) },
    encrypted_credentials: JSON.stringify(encrypted),
    credential_fingerprint: fingerprint,
    status: "configured",
    last_checked_at: null,
    updated_at: nowIso(),
  });
  await getStore().writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: "editor.database.connection_created",
    resource_type: "project",
    resource_id: project.id,
    metadata: { connectionId: id, provider, environment, fingerprint: `${fingerprint.slice(0, 8)}…` },
  });
  return connectionView(row);
}

export async function listDatabaseConnections(auth: AuthContext, projectId: string): Promise<DatabaseConnectionView[]> {
  const { project } = await requireEditorProject(auth, projectId);
  const rows = await getStore().list<Record<string, unknown>>("project_database_connections", { org_id: auth.orgId, project_id: project.id }, { orderBy: "created_at", ascending: false, limit: 100 });
  return rows.filter((row) => row.status !== "revoked").map(connectionView);
}

export async function revokeDatabaseConnection(auth: AuthContext, projectId: string, connectionId: string): Promise<DatabaseConnectionView> {
  const { project } = await requireEditorProject(auth, projectId);
  const id = String(connectionId ?? "").trim();
  if (!id || id.length > 160 || id.includes("/") || id.includes("\\") || id.includes("..")) throw new AppError("VALIDATION_ERROR", "Connection id is invalid.", 400);
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("project_database_connections", { id, org_id: auth.orgId, project_id: project.id });
  if (!row) throw new AppError("NOT_FOUND", "Database connection not found.", 404);
  const updated = await store.updateRows("project_database_connections", { id }, { status: "revoked", encrypted_credentials: "", updated_at: nowIso() });
  await store.writeAudit({
    org_id: auth.orgId,
    actor_user_id: auth.userId,
    action: "editor.database.connection_revoked",
    resource_type: "project",
    resource_id: project.id,
    metadata: { connectionId: id },
  });
  return connectionView(updated[0] ?? { ...row, status: "revoked" });
}

function isPrivateIp(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized === "::1" || normalized === "::" || normalized.startsWith("fc") || normalized.startsWith("fd") || normalized.startsWith("fe80")) return true;
  const v4 = normalized.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  if (a === 10 || a === 127 || a === 0 || a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

async function tcpProbe(host: string, port: number, timeoutMs = 3000): Promise<{ ok: boolean; detail: string }> {
  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await lookup(host, { all: true });
  } catch {
    return { ok: false, detail: "Host could not be resolved." };
  }
  if (resolved.length === 0) return { ok: false, detail: "Host did not resolve." };
  if (resolved.some((entry) => isPrivateIp(entry.address))) return { ok: false, detail: "Host resolves to a private or metadata address." };
  return new Promise((resolvePromise) => {
    const socket = createConnection({ host, port });
    let settled = false;
    const finish = (ok: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolvePromise({ ok, detail });
    };
    socket.setTimeout(timeoutMs, () => finish(false, "Connection timed out."));
    socket.once("connect", () => finish(true, "TCP connection succeeded."));
    socket.once("error", () => finish(false, "TCP connection failed."));
  });
}

export async function verifyDatabaseConnection(auth: AuthContext, projectId: string, connectionId: string): Promise<{ connection: DatabaseConnectionView; verified: boolean; detail: string }> {
  const { project } = await requireEditorProject(auth, projectId);
  const id = String(connectionId ?? "").trim();
  if (!id || id.length > 160 || id.includes("/") || id.includes("\\") || id.includes("..")) throw new AppError("VALIDATION_ERROR", "Connection id is invalid.", 400);
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("project_database_connections", { id, org_id: auth.orgId, project_id: project.id });
  if (!row || row.status === "revoked") throw new AppError("NOT_FOUND", "Database connection not found.", 404);
  const provider = String(row.provider ?? "") as DatabaseProvider;
  const metadata = row.connection_metadata && typeof row.connection_metadata === "object" ? (row.connection_metadata as Record<string, unknown>) : {};
  let verified = false;
  let detail = "";
  if (provider === "sqlite") {
    withSqlite(auth.orgId, project.id, (db) => db.exec("select 1"));
    verified = true;
    detail = "Workspace-isolated SQLite database is ready.";
  } else if (typeof metadata.host === "string" && typeof metadata.port === "number") {
    const probe = await tcpProbe(metadata.host, metadata.port);
    verified = probe.ok;
    detail = probe.detail;
  } else {
    detail = "No host/port metadata configured for a live connection probe; credentials remain encrypted and unverified.";
  }
  if (typeof row.encrypted_credentials !== "string" || !row.encrypted_credentials) {
    throw new AppError("CONNECTOR_AUTH_REQUIRED", "Stored credential is unavailable. Recreate the connection.", 401);
  }
  try {
    const parsed = JSON.parse(row.encrypted_credentials) as { keyId: string; ciphertext: string; iv: string; authTag: string; algorithm: "aes-256-gcm" };
    vault().decrypt(parsed, aadFor(auth.orgId, project.id, id));
  } catch {
    verified = false;
    detail = "Stored credential could not be decrypted with the current vault key.";
  }
  const checkedAt = nowIso();
  const updated = await store.updateRows("project_database_connections", { id }, { status: verified ? "verified" : "failed", last_checked_at: checkedAt, updated_at: checkedAt });
  await store.writeAudit({
    org_id: auth.orgId,
    actor_user_id: auth.userId,
    action: "editor.database.connection_verified",
    resource_type: "project",
    resource_id: project.id,
    metadata: { connectionId: id, provider, verified, detail },
  });
  return { connection: connectionView(updated[0] ?? { ...row, status: verified ? "verified" : "failed" }), verified, detail };
}
