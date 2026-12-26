import { AppError } from "@getlayers/shared";
import { requireEnvValue, type EnvLookup } from "../env/env-checker";
import type {
  CommandResult,
  HealthCheckResult,
  ProvisionedSandbox,
  SandboxAdapter,
  SandboxAdapterDeps,
  SandboxAdapterKey,
  FetchLike,
  SandboxCommand,
  SandboxProjectFile,
  SandboxProvisionOptions,
} from "../types";
import { asNumber, asString } from "../types";

export interface HttpAdapterSpec {
  key: SandboxAdapterKey;
  displayName: string;
  kind: "remote_vm" | "self_hosted";
  envVarNames: Record<string, string>;
  requiredKeys: string[];
  defaultBaseUrl?: string;
  buildAuth: (deps: SandboxAdapterDeps) => Record<string, string>;
  healthPath: (deps: SandboxAdapterDeps) => string;
  provisionPath: (deps: SandboxAdapterDeps) => string;
  destroyPath: (sandboxId: string) => string;
  filesPath: (sandboxId: string) => string;
  commandPath: (sandboxId: string) => string;
  previewPath: (sandboxId: string, port: number) => string;
  snapshotPath: (sandboxId: string) => string;
  baseUrl: (deps: SandboxAdapterDeps) => string;
  extraHeaders?: (deps: SandboxAdapterDeps) => Record<string, string>;
  provisionBody?: (opts: SandboxProvisionOptions, deps: SandboxAdapterDeps) => Record<string, unknown>;
}

function safeFetchError(error: unknown): { message: string; code: string } {
  if (error instanceof AppError) return { message: error.message, code: error.code };
  const maybe = error as { code?: string; name?: string; message?: string };
  if (maybe?.name === "TimeoutError" || maybe?.name === "AbortError") {
    return { message: "Provider request timed out.", code: "TIMEOUT" };
  }
  return { message: maybe?.message ? String(maybe.message).slice(0, 200) : "Provider request failed.", code: maybe?.code ? String(maybe.code) : "PROVIDER_ERROR" };
}

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

function isPrivateOrMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host) return true;
  if (host === "metadata.google.internal" || host === "metadata.google" || host === "metadata.azure.com" || host === "169.254.169.254" || host === "100.100.100.200") return true;
  if (host === "0.0.0.0" || host === "::" || host === "::1" || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (/^(?:0\.|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host)) return true;
  if (host.includes(":") && (/^(?:fc|fd|fe[89ab]|ff|::ffff:|::\d|::[0-9a-f]{1,4}:|64:ff9b|2001:db8|2001:0?:|2002:|100::)/i.test(host) || !/^[23][0-9a-f]{3}:/i.test(host))) return true;
  return false;
}

function validateAdapterBaseUrl(spec: HttpAdapterSpec, rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError("VALIDATION_ERROR", `${spec.key} apiBase URL is invalid.`, 400);
  }
  if (parsed.username || parsed.password) {
    throw new AppError("VALIDATION_ERROR", `${spec.key} apiBase URL must not embed credentials.`, 400);
  }
  if (spec.kind === "remote_vm") {
    if (parsed.protocol !== "https:") {
      throw new AppError("VALIDATION_ERROR", `${spec.key} apiBase URL must use https.`, 400);
    }
    if (parsed.search || parsed.hash) {
      throw new AppError("VALIDATION_ERROR", `${spec.key} apiBase URL must not include query or fragment.`, 400);
    }
    if (spec.defaultBaseUrl) {
      const allowed = new URL(spec.defaultBaseUrl);
      const allowedPrefix = allowed.pathname.replace(/\/+$/, "");
      if (parsed.origin !== allowed.origin || (allowedPrefix && parsed.pathname !== allowedPrefix && !parsed.pathname.startsWith(`${allowedPrefix}/`))) {
        throw new AppError("EGRESS_DENIED", `${spec.key} apiBase origin/path is not allowlisted.`, 403);
      }
    }
  } else {
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new AppError("VALIDATION_ERROR", `${spec.key} apiBase URL must use http or https.`, 400);
    }
    if (parsed.search || parsed.hash) {
      throw new AppError("VALIDATION_ERROR", `${spec.key} apiBase URL must not include query or fragment.`, 400);
    }
    if (isPrivateOrMetadataHost(parsed.hostname)) {
      throw new AppError("EGRESS_DENIED", `${spec.key} apiBase URL cannot target private, loopback, or metadata hosts.`, 403);
    }
  }
  return parsed.toString().replace(/\/+$/, "");
}

function assertSafeSandboxId(sandboxId: string): string {
  const clean = String(sandboxId ?? "").trim();
  if (!clean || clean === "." || clean === ".." || /[\\/]/.test(clean) || clean.length > 200) {
    throw new AppError("VALIDATION_ERROR", "sandboxId is invalid.", 400);
  }
  return encodeURIComponent(clean);
}

async function requestJson<T>(
  deps: SandboxAdapterDeps,
  url: string,
  init: RequestInit,
  spec: HttpAdapterSpec,
): Promise<T> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    ...specHeaders(init.headers),
    ...spec.buildAuth(deps),
    ...spec.extraHeaders?.(deps),
  };
  let response: Response;
  try {
    response = await deps.fetchImpl(url, { ...init, headers, redirect: "error", signal: AbortSignal.timeout(deps.timeoutMs) });
  } catch (error) {
    const safe = safeFetchError(error);
    throw new AppError("PROVIDER_ERROR", `${spec.key} request failed: ${safe.message}`, 502, { adapterKey: spec.key, errorCode: safe.code });
  }
  let text = "";
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_RESPONSE_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new AppError("PROVIDER_ERROR", `${spec.key} response exceeded maximum allowed size.`, 502, { adapterKey: spec.key });
          }
          chunks.push(value);
        }
      }
      text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
    } catch (err) {
      if (err instanceof AppError) throw err;
      text = "";
    }
  }
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const code = typeof (parsed as { code?: unknown } | null)?.code === "string" ? String((parsed as { code?: unknown }).code) : `HTTP_${response.status}`;
    const message = typeof (parsed as { message?: unknown } | null)?.message === "string" ? String((parsed as { message?: unknown }).message).slice(0, 200) : `Provider returned HTTP ${response.status}.`;
    throw new AppError("PROVIDER_ERROR", `${spec.key}: ${message}`, 502, { adapterKey: spec.key, errorCode: code, status: response.status });
  }
  return (parsed ?? {}) as T;
}

function specHeaders(init?: HeadersInit): Record<string, string> {
  if (!init) return {};
  if (init instanceof Headers) return Object.fromEntries(init.entries());
  if (Array.isArray(init)) return Object.fromEntries(init);
  return { ...init };
}

function requireAll(spec: HttpAdapterSpec, deps: SandboxAdapterDeps): void {
  for (const key of spec.requiredKeys) {
    const envName = spec.envVarNames[key];
    if (!envName) continue;
    requireEnvValue(envName, deps.env);
  }
}

export function createHttpSandboxAdapter(spec: HttpAdapterSpec, deps: SandboxAdapterDeps): SandboxAdapter {
  const base = () => validateAdapterBaseUrl(spec, spec.baseUrl(deps));
  return {
    key: spec.key,
    displayName: spec.displayName,
    kind: spec.kind,
    envVarNames: spec.envVarNames,
    requiredEnvVars: () => spec.requiredKeys.map((key) => spec.envVarNames[key]).filter((v): v is string => Boolean(v)),
    async healthCheck(): Promise<HealthCheckResult> {
      const started = Date.now();
      try {
        requireAll(spec, deps);
        const res = await requestJson<Record<string, unknown>>(deps, `${base()}${spec.healthPath(deps)}`, { method: "GET" }, spec);
        const ok = res.ok !== false && res.healthy !== false;
        return { ok, latencyMs: Date.now() - started, ...(ok ? {} : { error: "Provider reported unhealthy." }) };
      } catch (error) {
        const safe = safeFetchError(error);
        return { ok: false, latencyMs: Date.now() - started, error: safe.message, errorCode: safe.code };
      }
    },
    async provision(opts: SandboxProvisionOptions): Promise<ProvisionedSandbox> {
      requireAll(spec, deps);
      const body = spec.provisionBody ? spec.provisionBody(opts, deps) : { ...opts };
      const res = await requestJson<Record<string, unknown>>(deps, `${base()}${spec.provisionPath(deps)}`, { method: "POST", body: JSON.stringify(body) }, spec);
      const sandboxId = asString(res.sandboxId ?? res.sandboxID ?? res.id ?? res.workspaceId, "");
      if (!sandboxId) throw new AppError("PROVIDER_ERROR", `${spec.key} did not return a sandbox id.`, 502, { adapterKey: spec.key });
      return { sandboxId, providerRef: asString(res.providerRef ?? res.ref ?? res.workspaceId ?? sandboxId, sandboxId) };
    },
    async destroy(sandboxId: string): Promise<void> {
      requireAll(spec, deps);
      await requestJson<Record<string, unknown>>(deps, `${base()}${spec.destroyPath(assertSafeSandboxId(sandboxId))}`, { method: "DELETE" }, spec);
    },
    async syncFiles(sandboxId: string, files: SandboxProjectFile[]): Promise<void> {
      requireAll(spec, deps);
      await requestJson<Record<string, unknown>>(deps, `${base()}${spec.filesPath(assertSafeSandboxId(sandboxId))}`, { method: "PUT", body: JSON.stringify({ files }) }, spec);
    },
    async runCommand(sandboxId: string, cmd: SandboxCommand): Promise<CommandResult> {
      requireAll(spec, deps);
      const started = Date.now();
      const res = await requestJson<Record<string, unknown>>(deps, `${base()}${spec.commandPath(assertSafeSandboxId(sandboxId))}`, { method: "POST", body: JSON.stringify(cmd) }, spec);
      return {
        exitCode: asNumber(res.exitCode ?? res.exit_code ?? (res.ok === false ? 1 : 0), 0),
        stdout: String(res.stdout ?? ""),
        stderr: String(res.stderr ?? ""),
        durationMs: asNumber(res.durationMs, Date.now() - started),
      };
    },
    async getPreviewUrl(sandboxId: string, port: number): Promise<string> {
      requireAll(spec, deps);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new AppError("VALIDATION_ERROR", "Preview port must be between 1 and 65535.", 400);
      }
      const res = await requestJson<Record<string, unknown>>(deps, `${base()}${spec.previewPath(assertSafeSandboxId(sandboxId), port)}`, { method: "GET" }, spec);
      const url = asString(res.url ?? res.previewUrl, "");
      if (!url) throw new AppError("PROVIDER_ERROR", `${spec.key} did not return a preview URL.`, 502, { adapterKey: spec.key });
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new AppError("PROVIDER_ERROR", `${spec.key} returned an invalid preview URL.`, 502, { adapterKey: spec.key });
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new AppError("PROVIDER_ERROR", `${spec.key} returned a disallowed preview URL scheme.`, 502, { adapterKey: spec.key });
      }
      if (parsed.username || parsed.password || isPrivateOrMetadataHost(parsed.hostname)) {
        throw new AppError("EGRESS_DENIED", `${spec.key} returned a blocked preview URL.`, 403, { adapterKey: spec.key });
      }
      return url;
    },
    async snapshot(sandboxId: string): Promise<{ snapshotRef: string }> {
      requireAll(spec, deps);
      const res = await requestJson<Record<string, unknown>>(deps, `${base()}${spec.snapshotPath(assertSafeSandboxId(sandboxId))}`, { method: "POST", body: JSON.stringify({}) }, spec);
      const snapshotRef = asString(res.snapshotRef ?? res.snapshotId ?? res.id, "");
      if (!snapshotRef) throw new AppError("PROVIDER_ERROR", `${spec.key} did not return a snapshot reference.`, 502, { adapterKey: spec.key });
      return { snapshotRef };
    },
  };
}

export async function withTimeout<T>(fn: () => Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((resolve) => {
        controller.signal.addEventListener("abort", () => resolve(fallback), { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function defaultFetch(): FetchLike {
  return (input, init) => fetch(input as string, init);
}

export type { EnvLookup };
