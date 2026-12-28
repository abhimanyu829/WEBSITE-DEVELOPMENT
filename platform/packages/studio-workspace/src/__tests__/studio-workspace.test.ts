import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppError } from "@getlayers/shared";
import {
  autoRecoveryEnabled,
  buildWithSandboxRecovery,
  ensureSandboxBinding,
  getActiveBinding,
  heartbeatBinding,
  isBindingUsable,
  isSandboxNotFoundError,
  provisionBinding,
  syncCanonicalFiles,
  withSandboxRecovery,
  workspaceUnavailableError,
  type SandboxProviderLike,
  type StudioWorkspaceStore,
} from "../index";

class MemoryStore implements StudioWorkspaceStore {
  tables = new Map<string, Array<Record<string, unknown>>>();
  private matches(row: Record<string, unknown>, filter: Record<string, unknown>): boolean {
    for (const [key, expected] of Object.entries(filter)) {
      if (expected === undefined) continue;
      const actual = row[key];
      if (Array.isArray(expected)) {
        if (!expected.includes(actual as string | number)) return false;
      } else if (expected === null) {
        if (actual !== null && actual !== undefined) return false;
      } else if (actual !== expected) return false;
    }
    return true;
  }
  rows(table: string): Array<Record<string, unknown>> {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }
  async getOne<T = Record<string, unknown>>(table: string, filter: Record<string, unknown>): Promise<T | null> {
    const row = this.rows(table).find((candidate) => this.matches(candidate, filter));
    return row ? (structuredClone(row) as T) : null;
  }
  async list<T = Record<string, unknown>>(table: string, filter: Record<string, unknown> = {}, options: { orderBy?: string; ascending?: boolean; limit?: number } = {}): Promise<T[]> {
    let rows = this.rows(table).filter((candidate) => this.matches(candidate, filter)).map((row) => structuredClone(row));
    if (options.orderBy) {
      const key = options.orderBy;
      const dir = options.ascending === false ? -1 : 1;
      rows = rows.sort((a, b) => String(a[key] ?? "").localeCompare(String(b[key] ?? "")) * dir);
    }
    if (typeof options.limit === "number") rows = rows.slice(0, options.limit);
    return rows as T[];
  }
  async insertRow(table: string, row: Record<string, unknown>): Promise<Record<string, unknown>> {
    const prepared = { id: row.id ?? randomUUID(), created_at: row.created_at ?? new Date().toISOString(), ...row };
    this.rows(table).push(prepared);
    return structuredClone(prepared);
  }
  async updateRows(table: string, filter: Record<string, unknown>, patch: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
    const updated: Array<Record<string, unknown>> = [];
    const list = this.rows(table);
    for (let i = 0; i < list.length; i += 1) {
      if (this.matches(list[i]!, filter)) {
        list[i] = { ...list[i]!, ...patch };
        updated.push(structuredClone(list[i]!));
      }
    }
    return updated;
  }
}

class FakeProvider implements SandboxProviderLike {
  readonly name = "fake-remote";
  private counter = 0;
  dead = new Set<string>();
  failCreate = false;
  healthOk = true;
  hangHealth = false;
  destroyed: string[] = [];
  synced = new Map<string, Array<{ path: string; content: string }>>();
  creates = 0;
  builds = 0;
  async create() {
    if (this.failCreate) throw new AppError("PROVIDER_ERROR", "Sandbox service returned 404.", 502);
    this.creates += 1;
    const id = `sbx-${this.counter += 1}`;
    return { id, provider: this.name, status: "ready", expiresAt: new Date(Date.now() + 3600_000).toISOString() };
  }
  async syncFiles(sandboxId: string, files: Array<{ path: string; content: string }>) {
    if (this.dead.has(sandboxId)) throw new AppError("PROVIDER_ERROR", "Sandbox service returned 404.", 502);
    this.synced.set(sandboxId, files.map((f) => ({ ...f })));
  }
  async build(sandboxId: string, files: Array<{ path: string; content: string }>) {
    this.builds += 1;
    if (this.dead.has(sandboxId) || sandboxId === "missing") throw new AppError("PROVIDER_ERROR", "Sandbox service returned 404.", 502);
    return { ok: true, log: `built ${files.length}`, issues: [] };
  }
  async getPreviewUrl(sandboxId: string) {
    if (this.dead.has(sandboxId)) throw new AppError("PROVIDER_ERROR", "Sandbox service returned 404.", 502);
    return `https://preview.test/${sandboxId}`;
  }
  async destroy(sandboxId: string) {
    this.destroyed.push(sandboxId);
  }
  async health() {
    if (this.hangHealth) return new Promise<{ ok: boolean; detail: string }>(() => undefined);
    return this.healthOk ? { ok: true, detail: "healthy" } : { ok: false, detail: "unhealthy" };
  }
}

const CANONICAL = [
  { path: "index.html", content: "<html><body>forma</body></html>" },
  { path: ".env", content: "SECRET=should_not_sync" },
];

describe("studio-workspace binding lifecycle and canonical sync", () => {
  it("provisions, health-checks, binds and syncs canonical files (excluding secrets)", async () => {
    const store = new MemoryStore();
    const provider = new FakeProvider();
    const binding = await provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL });
    expect(binding.status).toBe("ready");
    expect(binding.provider_sandbox_id).toBe("sbx-1");
    expect(binding.last_health_check_at).toBeTruthy();
    const synced = provider.synced.get("sbx-1") ?? [];
    expect(synced.map((f) => f.path)).toEqual(["index.html"]);
    expect(JSON.stringify(synced)).not.toContain("SECRET=should_not_sync");
    const active = await getActiveBinding(store, "p1");
    expect(active?.id).toBe(binding.id);
    expect(isBindingUsable(active)).toBe(true);
  });

  it("tracks a single active binding per project when re-provisioning", async () => {
    const store = new MemoryStore();
    const provider = new FakeProvider();
    await provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL });
    const second = await provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL });
    const activeRows = await store.list("project_sandbox_bindings", { project_id: "p1", status: ["ready", "degraded"] });
    expect(activeRows).toHaveLength(1);
    expect(activeRows[0]!.id).toBe(second.id);
    const all = await store.list("project_sandbox_bindings", { project_id: "p1" });
    expect(all.some((r) => r.status === "expired")).toBe(true);
  });

  it("heartbeats extend TTL and expired bindings are re-provisioned", async () => {
    const store = new MemoryStore();
    const provider = new FakeProvider();
    const binding = await provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL, ttlSeconds: 60 });
    const extended = await heartbeatBinding({ store, projectId: "p1", ttlSeconds: 7200 });
    expect(Date.parse(String(extended?.expires_at))).toBeGreaterThan(Date.parse(String(binding.expires_at)));
    await store.updateRows("project_sandbox_bindings", { id: binding.id }, { expires_at: new Date(Date.now() - 1000).toISOString() });
    const next = await ensureSandboxBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL });
    expect(next.provider_sandbox_id).toBe("sbx-2");
    expect(provider.creates).toBe(2);
  });

  it("auto-recovery wrapper recovers from a killed/404 sandbox exactly once and records recovery events", async () => {
    const store = new MemoryStore();
    const provider = new FakeProvider();
    const first = await provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL });
    // Kill the provider-side sandbox without updating the binding: next call returns raw 404.
    provider.dead.add(first.provider_sandbox_id);
    provider.synced.clear();
    const result = await withSandboxRecovery({
      store,
      provider,
      projectId: "p1",
      orgId: "o1",
      canonicalFiles: CANONICAL,
      operation: "build",
      fn: async ({ sandboxId, recovered }) => ({ built: await provider.build(sandboxId, CANONICAL), recovered, sandboxId }),
    });
    expect(result.recovered).toBe(true);
    expect(result.sandboxId).toBe("sbx-2");
    expect(result.built.ok).toBe(true);
    expect(provider.synced.get("sbx-2")?.map((f) => f.path)).toEqual(["index.html"]);
    const events = await store.list<Record<string, unknown>>("sandbox_recovery_events", { project_id: "p1" });
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events.some((e) => e.old_binding === "sbx-1" && e.new_binding === "sbx-2" && e.reason === "recovered")).toBe(true);
    const active = await getActiveBinding(store, "p1");
    expect(active?.provider_sandbox_id).toBe("sbx-2");
    expect(active?.status).toBe("ready");
  });

  it("returns structured SANDBOX_UNAVAILABLE (never raw provider 404) when the provider is fully down", async () => {
    const store = new MemoryStore();
    const provider = new FakeProvider();
    await provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL });
    // Mark provider fully down: existing binding dead and new creates fail.
    provider.failCreate = true;
    for (const id of ["sbx-1"]) provider.dead.add(id);
    let caught: unknown;
    try {
      await withSandboxRecovery({
        store,
        provider,
        projectId: "p1",
        orgId: "o1",
        canonicalFiles: CANONICAL,
        operation: "build",
        fn: async ({ sandboxId }) => provider.build(sandboxId, CANONICAL),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).code).toBe("SANDBOX_UNAVAILABLE");
    expect((caught as AppError).message).not.toContain("Sandbox service returned 404");
    expect((caught as AppError).message).toMatch(/Workspace temporarily unavailable|Workspace was restarted/);
    expect((caught as AppError).details).toMatchObject({ retryable: true, code: "SANDBOX_UNAVAILABLE" });
  });

  it("feature flag disables auto-recovery while keeping the legacy raw error path", async () => {
    expect(autoRecoveryEnabled(() => undefined)).toBe(true);
    expect(autoRecoveryEnabled(() => "false")).toBe(false);
    expect(autoRecoveryEnabled(() => "true")).toBe(true);
    const store = new MemoryStore();
    const provider = new FakeProvider();
    const binding = await provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL });
    provider.dead.add(binding.provider_sandbox_id);
    await expect(
      withSandboxRecovery({
        store,
        provider,
        projectId: "p1",
        orgId: "o1",
        canonicalFiles: CANONICAL,
        operation: "build",
        recoveryEnabled: false,
        fn: async ({ sandboxId }) => provider.build(sandboxId, CANONICAL),
      }),
    ).rejects.toThrow(/Sandbox service returned 404/);
    expect(provider.creates).toBe(1);
  });

  it("buildWithSandboxRecovery reports recovered flag and syncs canonical files", async () => {
    const store = new MemoryStore();
    const provider = new FakeProvider();
    const binding = await provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL });
    provider.dead.add(binding.provider_sandbox_id);
    const built = await buildWithSandboxRecovery({
      store,
      provider,
      projectId: "p1",
      orgId: "o1",
      canonicalFiles: CANONICAL,
      files: [{ path: "index.html", content: "<html><body>abhibhi</body></html>" }],
    });
    expect(built.ok).toBe(true);
    expect(built.recovered).toBe(true);
    expect(built.sandboxId).toBe("sbx-2");
  });

  it("detects sandbox 404 variants and translates provisioning failures without leaking provider messages", async () => {
    expect(isSandboxNotFoundError(new Error("Sandbox service returned 404."))).toBe(true);
    expect(isSandboxNotFoundError(new AppError("PROVIDER_ERROR", "Sandbox has expired.", 502))).toBe(true);
    expect(isSandboxNotFoundError(new Error("Build validation failed"))).toBe(false);
    expect(workspaceUnavailableError().message).toBe("Workspace was restarted. Your edit was not applied. Retry.");
    expect(workspaceUnavailableError({ reason: "provider_down" }).message).toBe("Workspace temporarily unavailable — retry.");
    const store = new MemoryStore();
    const provider = new FakeProvider();
    provider.failCreate = true;
    await expect(provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL })).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE" });
    const failed = await store.list<Record<string, unknown>>("project_sandbox_bindings", { project_id: "p1" });
    // Failed before insert (create throws) => no raw message row; either way no leaked 404 row.
    expect(JSON.stringify(failed)).not.toContain("Sandbox service returned 404");
  });

  it("syncCanonicalFiles skips unified sensitive paths and invalid paths", async () => {
    const provider = new FakeProvider();
    const result = await syncCanonicalFiles({
      provider,
      sandboxId: "sbx-x",
      files: [
        { path: "index.html", content: "<html></html>" },
        { path: ".env", content: "SECRET=1" },
        { path: ".env.local", content: "SECRET=2" },
        { path: "secrets.json", content: "{}" },
        { path: ".git/HEAD", content: "ref" },
        { path: ".ssh/id_rsa", content: "key" },
        { path: "service-account-prod.json", content: "{}" },
        { path: "kubeconfig", content: "apiVersion" },
        { path: "terraform.tfstate", content: "{}" },
        { path: ".netrc", content: "machine" },
        { path: "../escape.html", content: "bad" },
      ],
    });
    expect(result.syncedFiles).toBe(1);
    expect(result.skipped.length).toBeGreaterThanOrEqual(10);
  });

  it("fails closed on unhealthy/timed-out health checks and destroys the orphan sandbox", async () => {
    const store = new MemoryStore();
    const unhealthy = new FakeProvider();
    unhealthy.healthOk = false;
    await expect(provisionBinding({ store, provider: unhealthy, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL })).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE" });
    expect(unhealthy.destroyed).toEqual(["sbx-1"]);
    const failedRows = await store.list<Record<string, unknown>>("project_sandbox_bindings", { project_id: "p1" });
    expect(failedRows.some((row) => row.status === "failed")).toBe(true);

    const hanging = new FakeProvider();
    hanging.hangHealth = true;
    const started = Date.now();
    await expect(provisionBinding({ store, provider: hanging, projectId: "p2", orgId: "o1", canonicalFiles: CANONICAL, timeoutMs: 30 })).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE" });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(hanging.destroyed).toEqual(["sbx-1"]);
  });

  it("times out hanging sandbox operations with a friendly structured error", async () => {
    const store = new MemoryStore();
    const provider = new FakeProvider();
    await provisionBinding({ store, provider, projectId: "p1", orgId: "o1", canonicalFiles: CANONICAL });
    await expect(
      withSandboxRecovery({
        store,
        provider,
        projectId: "p1",
        orgId: "o1",
        canonicalFiles: CANONICAL,
        operation: "build",
        timeoutMs: 30,
        fn: async () => new Promise<never>(() => undefined),
      }),
    ).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE", message: "Workspace temporarily unavailable — retry." });
  });
});
