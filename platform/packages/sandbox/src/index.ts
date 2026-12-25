import { AppError, validateProjectPath } from "@getlayers/shared";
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

export interface SandboxProvider {
  readonly name: string;
  create(input: { orgId: string; projectId: string; ttlSeconds?: number }): Promise<SandboxHandle>;
  syncFiles(sandboxId: string, files: SandboxFile[]): Promise<void>;
  /** Validate / build the current file snapshot inside the isolated runtime. */
  build(sandboxId: string, files: SandboxFile[]): Promise<BuildResult>;
  getPreviewUrl(sandboxId: string): Promise<string | null>;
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
    issues.push("Missing index.html entry page.");
  } else {
    const html = index.content;
    log.push(`[build] entry index.html · ${(html.length / 1024).toFixed(1)} KB · ${files.length} file(s)`);
    if (html.length > MAX_HTML_BYTES) issues.push("index.html exceeds the 1.5 MB limit.");
    if (!/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) issues.push("index.html is not a complete HTML document.");
    if (!/<title>[^<]+<\/title>/i.test(html)) issues.push("index.html is missing a <title> element.");
    if (!/<meta[^>]+name=["']viewport["']/i.test(html)) issues.push("index.html is missing a responsive viewport meta tag.");
    if (/<script[^>]+\bsrc\s*=\s*["']https?:/i.test(html)) issues.push("External <script src> is not allowed in generated sites.");
    if (/<link[^>]+rel=["']stylesheet["'][^>]+href=["']https?:/i.test(html)) issues.push("External stylesheets are not allowed; inline the CSS instead.");
    if (/javascript\s*:/i.test(html)) issues.push("javascript: URLs are not allowed.");
    log.push(`[build] self-contained check · external scripts blocked · scripts run in opaque origin`);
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
  private readonly handles = new Map<string, { orgId: string; projectId: string; expiresAt: number; files: SandboxFile[] }>();

  async create(input: { orgId: string; projectId: string; ttlSeconds?: number }): Promise<SandboxHandle> {
    const id = `sbx_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const ttl = (input.ttlSeconds ?? 3600) * 1000;
    this.handles.set(id, { orgId: input.orgId, projectId: input.projectId, expiresAt: Date.now() + ttl, files: [] });
    return { id, provider: this.name, status: "ready", expiresAt: new Date(Date.now() + ttl).toISOString() };
  }

  async syncFiles(sandboxId: string, files: SandboxFile[]): Promise<void> {
    const handle = this.handles.get(sandboxId);
    if (!handle) throw new AppError("NOT_FOUND", "Sandbox has expired. Re-open the project to provision a new one.", 404);
    handle.files = files.map((f) => ({ ...f }));
  }

  async build(sandboxId: string, files: SandboxFile[]): Promise<BuildResult> {
    const handle = this.handles.get(sandboxId);
    if (!handle) {
      // Stateless verification is safe for static artifacts: nothing is executed.
      return validateStaticArtifact(files);
    }
    handle.files = files.map((f) => ({ ...f }));
    return validateStaticArtifact(files);
  }

  async getPreviewUrl(sandboxId: string): Promise<string | null> {
    return this.handles.has(sandboxId) ? `/api/sandbox/${sandboxId}/preview` : null;
  }

  async destroy(sandboxId: string): Promise<void> {
    this.handles.delete(sandboxId);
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
    await this.request(`/sandboxes/${sandboxId}/files`, { method: "PUT", body: JSON.stringify({ files }) });
  }

  async build(sandboxId: string, files: SandboxFile[]): Promise<BuildResult> {
    await this.syncFiles(sandboxId, files);
    return this.request<BuildResult>(`/sandboxes/${sandboxId}/build`, { method: "POST", body: JSON.stringify({ command: "build" }) });
  }

  async getPreviewUrl(sandboxId: string): Promise<string | null> {
    const data = await this.request<{ url: string | null }>(`/sandboxes/${sandboxId}/preview`, { method: "POST" });
    return data.url;
  }

  async destroy(sandboxId: string): Promise<void> {
    await this.request(`/sandboxes/${sandboxId}`, { method: "DELETE" });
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
