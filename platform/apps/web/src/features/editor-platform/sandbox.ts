import { readEnv } from "@getlayers/shared/env";

export interface SandboxRuntimePolicy {
  mode: "local-html" | "remote";
  providerConfigured: boolean;
  providerUrlScheme: "https" | "http-local" | "none";
  defaultTtlSeconds: number;
  maxTtlSeconds: number;
  provisionTimeoutMs: number;
  limits: {
    memoryMb: number;
    cpuMillicores: number;
    pids: number;
    maxFiles: number;
    maxCommandMs: number;
  };
  isolation: {
    nonRoot: boolean;
    readOnlyRootfs: boolean;
    dockerSocketMounted: false;
    hostMounts: false;
    networkDefaultDeny: boolean;
    runAsUser: number;
  };
}

function boundedInt(key: string, fallback: number, min: number, max: number): number {
  const raw = readEnv(key);
  const parsed = raw === undefined ? Number.NaN : Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

/**
 * Workspace sandbox policy shared by provisioning, health and UI reporting.
 * Remote providers must be HTTPS (or explicit localhost in development); the
 * control plane never injects a Docker socket or host mount into a sandbox.
 */
export function getSandboxRuntimePolicy(): SandboxRuntimePolicy {
  const url = readEnv("SANDBOX_SERVICE_URL");
  const token = readEnv("SANDBOX_SERVICE_TOKEN");
  const configured = Boolean(url && token);
  let scheme: SandboxRuntimePolicy["providerUrlScheme"] = "none";
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") scheme = "https";
      else if (parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1")) scheme = "http-local";
      else scheme = "none";
    } catch {
      scheme = "none";
    }
  }
  const maxTtlSeconds = boundedInt("EDITOR_SANDBOX_MAX_TTL_SECONDS", 7200, 60, 86_400);
  const defaultTtlSeconds = Math.min(maxTtlSeconds, boundedInt("EDITOR_SANDBOX_TTL_SECONDS", 3600, 60, maxTtlSeconds));
  return {
    mode: configured && scheme !== "none" ? "remote" : "local-html",
    providerConfigured: configured && scheme !== "none",
    providerUrlScheme: scheme,
    defaultTtlSeconds,
    maxTtlSeconds,
    provisionTimeoutMs: boundedInt("EDITOR_SANDBOX_TIMEOUT_MS", 15_000, 1_000, 120_000),
    limits: {
      memoryMb: boundedInt("EDITOR_SANDBOX_MEMORY_MB", 1024, 128, 16_384),
      cpuMillicores: boundedInt("EDITOR_SANDBOX_CPU_MILLICORES", 1000, 100, 16_000),
      pids: boundedInt("EDITOR_SANDBOX_PIDS", 128, 16, 2048),
      maxFiles: boundedInt("EDITOR_SANDBOX_MAX_FILES", 80, 1, 500),
      maxCommandMs: boundedInt("EDITOR_SANDBOX_COMMAND_TIMEOUT_MS", 60_000, 1_000, 120_000),
    },
    isolation: {
      nonRoot: true,
      readOnlyRootfs: true,
      dockerSocketMounted: false,
      hostMounts: false,
      networkDefaultDeny: true,
      runAsUser: 1000,
    },
  };
}

export function validateSandboxRuntimeConfig(): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  const url = readEnv("SANDBOX_SERVICE_URL");
  const token = readEnv("SANDBOX_SERVICE_TOKEN");
  if ((url && !token) || (!url && token)) issues.push("SANDBOX_SERVICE_URL and SANDBOX_SERVICE_TOKEN must be configured together.");
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.username || parsed.password) issues.push("Sandbox provider URL must not embed credentials.");
      if (parsed.protocol === "http:" && !["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) {
        issues.push("Remote sandbox provider URL must use HTTPS.");
      }
      if (parsed.pathname.includes("docker.sock")) issues.push("Docker socket endpoints are not permitted for sandboxes.");
    } catch {
      issues.push("SANDBOX_SERVICE_URL is not a valid URL.");
    }
  }
  return { ok: issues.length === 0, issues };
}

/** Clamps caller-provided lifecycle values to the configured workspace policy. */
export function effectiveSandboxLifecycle(input: { ttlSeconds?: number | undefined; timeoutMs?: number | undefined } = {}): { ttlSeconds: number; timeoutMs: number } {
  const policy = getSandboxRuntimePolicy();
  const requestedTtl = typeof input.ttlSeconds === "number" && Number.isFinite(input.ttlSeconds) ? Math.trunc(input.ttlSeconds) : policy.defaultTtlSeconds;
  const requestedTimeout = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) ? Math.trunc(input.timeoutMs) : policy.provisionTimeoutMs;
  return {
    ttlSeconds: Math.max(50, Math.min(policy.maxTtlSeconds, requestedTtl)),
    timeoutMs: Math.max(500, Math.min(120_000, requestedTimeout)),
  };
}
