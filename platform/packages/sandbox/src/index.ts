import { AppError, validateHtmlDocument, validateProjectPath } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";

export interface SandboxFile {
  path: string;
  content: string;
}

export interface SandboxHandle {
  id: string;
  provider: string;
  status: "provisioning" | "ready" | "idle" | "destroyed" | "failed";
  expiresAt: string;
  previewUrl?: string;
}

export interface BuildResult {
  ok: boolean;
  log: string;
  issues: string[];
  durationMs: number;
}

export interface SandboxOwner {
  orgId?: string;
  projectId?: string;
}

export interface SandboxProvider {
  readonly name: string;
  create(input: { orgId: string; projectId: string; ttlSeconds?: number }): Promise<SandboxHandle>;
  syncFiles(sandboxId: string, files: SandboxFile[], owner?: SandboxOwner): Promise<void>;
  /** Validate / build the current file snapshot inside the isolated runtime. */
  build(sandboxId: string, files: SandboxFile[], owner?: SandboxOwner): Promise<BuildResult>;
  getPreviewUrl(sandboxId: string, owner?: SandboxOwner): Promise<string | null>;
  destroy(sandboxId: string): Promise<void>;
  health(): Promise<{ ok: boolean; detail: string }>;
}

const MAX_HTML_BYTES = 1_500_000;
const MAX_FILES = 80;

/**
 * Validates static HTML artifacts without executing untrusted code in the
 * control plane. Previews run inside sandboxed iframes (opaque origin) and
 * hosted sites are served with a CSP sandbox header, so generated scripts can
 * never read platform cookies or call authenticated BFF routes.
 */
export function validateStaticArtifact(files: SandboxFile[]): BuildResult {
  const started = Date.now();
  const issues: string[] = [];
  const log: string[] = [];
  if (files.length === 0) issues.push("Project has no files.");
  if (files.length > MAX_FILES) issues.push(`Project has ${files.length} files; the limit is ${MAX_FILES}.`);
  const seen = new Set<string>();
  for (const file of files) {
    try {
      const clean = validateProjectPath(file.path);
      if (seen.has(clean)) issues.push(`Duplicate path: ${clean}`);
      seen.add(clean);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : "Invalid file path.");
    }
  }
  const index = files.find((f) => f.path === "index.html");
  if (!index) {
    // Framework projects (Next.js/Vite/Node) are valid without a static index.html.
    const pkg = files.find((f) => f.path === "package.json");
    if (pkg) {
      try {
        const parsed = JSON.parse(pkg.content) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
        const deps = { ...(parsed.dependencies ?? {}), ...(parsed.devDependencies ?? {}) };
        const hasFramework = Boolean(deps.next || deps.vite || parsed.scripts?.build || parsed.scripts?.dev);
        if (!hasFramework) issues.push("package.json has no build/dev script or supported framework.");
        log.push("[build] framework project manifest validated");
      } catch {
        issues.push("package.json is not valid JSON.");
      }
    } else {
      issues.push("Missing index.html entry page.");
    }
  } else {
    const html = index.content;
    log.push(`[build] entry index.html · ${(html.length / 1024).toFixed(1)} KB · ${files.length} file(s)`);
    log.push(`[build] self-contained check · external scripts blocked · scripts run in opaque origin`);
  }
  const htmlFiles = files.filter((f) => /\.html?$/i.test(f.path));
  for (const htmlFile of htmlFiles) {
    issues.push(...validateHtmlDocument(htmlFile.path, htmlFile.content, MAX_HTML_BYTES));
  }
  const ok = issues.length === 0;
  log.push(ok ? `[build] verification passed in ${Date.now() - started} ms` : `[build] verification failed with ${issues.length} issue(s)`);
  return { ok, log: log.join("\n"), issues, durationMs: Date.now() - started };
}

/**
 * Default local sandbox for self-contained HTML projects. It is ephemeral
 * (in-memory handles), never executes generated code in the server process,
 * and validates every artifact before preview or deploy.
 */
export class LocalHtmlSandboxProvider implements SandboxProvider {
  readonly name = "local-html";
  private readonly maxHandles = 100;
  private readonly handles = new Map<string, { orgId: string; projectId: string; expiresAt: number; files: SandboxFile[]; lastUsed: number }>();

  private getLiveHandle(sandboxId: string, owner?: SandboxOwner): { orgId: string; projectId: string; expiresAt: number; files: SandboxFile[]; lastUsed: number } | null {
    const handle = this.handles.get(sandboxId);
    if (!handle) return null;
    if (handle.expiresAt <= Date.now()) {
      this.handles.delete(sandboxId);
      return null;
    }
    if (owner?.orgId && handle.orgId !== owner.orgId) throw new AppError("FORBIDDEN", "Sandbox does not belong to this workspace.", 403);
    if (owner?.projectId && handle.projectId !== owner.projectId) throw new AppError("FORBIDDEN", "Sandbox does not belong to this project.", 403);
    handle.lastUsed = Date.now();
    return handle;
  }

  private pruneHandles(): void {
    const now = Date.now();
    for (const [id, handle] of this.handles) {
      if (handle.expiresAt <= now) this.handles.delete(id);
    }
    while (this.handles.size >= this.maxHandles) {
      let oldestId: string | null = null;
      let oldest = Number.POSITIVE_INFINITY;
      for (const [id, handle] of this.handles) {
        if (handle.lastUsed < oldest) {
          oldest = handle.lastUsed;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      this.handles.delete(oldestId);
    }
  }

  async create(input: { orgId: string; projectId: string; ttlSeconds?: number }): Promise<SandboxHandle> {
    this.pruneHandles();
    const id = `sbx_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const requestedTtl = Number(input.ttlSeconds ?? 3600);
    const ttlMs = Math.max(50, Math.min(86_400_000, Number.isFinite(requestedTtl) ? requestedTtl * 1000 : 3_600_000));
    this.handles.set(id, { orgId: input.orgId, projectId: input.projectId, expiresAt: Date.now() + ttlMs, files: [], lastUsed: Date.now() });
    return { id, provider: this.name, status: "ready", expiresAt: new Date(Date.now() + ttlMs).toISOString() };
  }

  async syncFiles(sandboxId: string, files: SandboxFile[], owner?: SandboxOwner): Promise<void> {
    const handle = this.getLiveHandle(sandboxId, owner);
    if (!handle) throw new AppError("NOT_FOUND", "Sandbox has expired. Re-open the project to provision a new one.", 404);
    handle.files = files.map((f) => ({ ...f }));
  }

  async build(sandboxId: string, files: SandboxFile[], owner?: SandboxOwner): Promise<BuildResult> {
    const handle = this.getLiveHandle(sandboxId, owner);
    if (!handle) throw new AppError("NOT_FOUND", "Sandbox has expired. Re-open the project to provision a new one.", 404);
    handle.files = files.map((f) => ({ ...f }));
    return validateStaticArtifact(files);
  }

  async getPreviewUrl(sandboxId: string, owner?: SandboxOwner): Promise<string | null> {
    const handle = this.getLiveHandle(sandboxId, owner);
    if (!handle) throw new AppError("NOT_FOUND", "Sandbox has expired. Re-open the project to provision a new one.", 404);
    return `/api/sandbox/${encodeURIComponent(sandboxId)}/preview`;
  }

  async destroy(sandboxId: string): Promise<void> {
    this.handles.delete(sandboxId);
  }

  /** Renders the current sandbox snapshot as a self-contained preview document. */
  async renderPreview(sandboxId: string, owner?: SandboxOwner): Promise<string | null> {
    const handle = this.getLiveHandle(sandboxId, owner);
    if (!handle) return null;
    const index = handle.files.find((f) => f.path === "index.html") ?? handle.files.find((f) => /\.html?$/i.test(f.path));
    if (!index) return null;
    let html = index.content;
    const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const file of handle.files) {
      const path = file.path.replace(/\\/g, "/");
      if (/\.css$/i.test(path)) {
        const re = new RegExp(`<link\\b[^>]*href=["'](?:\\./|/)?${escape(path)}(?:\\?[^"']*)?["'][^>]*>`, "gi");
        html = html.replace(re, () => `<style data-source="${path.replace(/"/g, "")}">${file.content}</style>`);
      }
      if (/\.m?js$/i.test(path)) {
        const re = new RegExp(`<script\\b([^>]*)src=["'](?:\\./|/)?${escape(path)}(?:\\?[^"']*)?["']([^>]*)></script>`, "gi");
        html = html.replace(re, (_match, before: string, after: string) => {
          const attrs = `${before} ${after}`;
          const isModule = /\btype=["']module["']/i.test(attrs);
          return `<script${isModule ? ' type="module"' : ""} data-source="${path.replace(/"/g, "")}">${file.content.replace(/<\/script/gi, "<\\/script")}</script>`;
        });
      }
    }
    return html;
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    return { ok: true, detail: `local-html sandbox ready · ${this.handles.size} active handle(s)` };
  }
}

/**
 * Adapter contract for a remote, VM-isolated runtime (E2B, Daytona, Modal or
 * a self-hosted Kubernetes + gVisor pool). Set SANDBOX_SERVICE_URL and
 * SANDBOX_SERVICE_TOKEN to route builds through that service.
 */
export class RemoteSandboxProvider implements SandboxProvider {
  readonly name: string;
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    name = "remote-sandbox",
  ) {
    this.name = name;
  }

  private sandboxPath(sandboxId: string, suffix: string): string {
    if (typeof sandboxId !== "string" || !/^[a-zA-Z0-9_-]{4,64}$/.test(sandboxId)) {
      throw new AppError("VALIDATION_ERROR", "Invalid sandbox identifier.", 400);
    }
    return `/sandboxes/${encodeURIComponent(sandboxId)}${suffix}`;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${this.baseUrl.replace(/\/$/, "")}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}`, ...(init?.headers ?? {}) },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Sandbox service returned ${response.status}.`, 502);
    return (await response.json()) as T;
  }

  async create(input: { orgId: string; projectId: string; ttlSeconds?: number }): Promise<SandboxHandle> {
    return this.request<SandboxHandle>("/sandboxes", { method: "POST", body: JSON.stringify(input) });
  }

  async syncFiles(sandboxId: string, files: SandboxFile[]): Promise<void> {
    await this.request(this.sandboxPath(sandboxId, "/files"), { method: "PUT", body: JSON.stringify({ files }) });
  }

  async build(sandboxId: string, files: SandboxFile[]): Promise<BuildResult> {
    await this.syncFiles(sandboxId, files);
    return this.request<BuildResult>(this.sandboxPath(sandboxId, "/build"), { method: "POST", body: JSON.stringify({ command: "build" }) });
  }

  async getPreviewUrl(sandboxId: string): Promise<string | null> {
    const data = await this.request<{ url: string | null }>(this.sandboxPath(sandboxId, "/preview"), { method: "POST" });
    return data.url;
  }

  async destroy(sandboxId: string): Promise<void> {
    await this.request(this.sandboxPath(sandboxId, ""), { method: "DELETE" });
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      const data = await this.request<{ ok: boolean; detail?: string }>("/health");
      return { ok: data.ok, detail: data.detail ?? "remote sandbox healthy" };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : "unreachable" };
    }
  }
}

let cachedSandbox: SandboxProvider | null = null;

export function getSandboxProvider(): SandboxProvider {
  if (cachedSandbox) return cachedSandbox;
  const url = readEnv("SANDBOX_SERVICE_URL");
  const token = readEnv("SANDBOX_SERVICE_TOKEN");
  if (url && token) {
    cachedSandbox = new RemoteSandboxProvider(url, token, readEnv("SANDBOX_PROVIDER_NAME") || "remote-sandbox");
  } else {
    cachedSandbox = new LocalHtmlSandboxProvider();
  }
  return cachedSandbox;
}
