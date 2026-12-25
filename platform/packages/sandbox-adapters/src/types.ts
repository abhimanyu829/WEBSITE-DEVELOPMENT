export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type SandboxAdapterKey = "e2b" | "daytona" | "modal" | "gvisor_self_hosted";

export type SandboxHealthStatus = "unknown" | "healthy" | "degraded" | "down";

export interface SandboxProjectFile {
  path: string;
  content: string;
}

export interface SandboxResourceSpec {
  cpuCores?: number;
  memoryMb?: number;
  diskMb?: number;
}

export interface SandboxProvisionOptions {
  orgId: string;
  projectId: string;
  ttlSeconds: number;
  resources?: SandboxResourceSpec;
}

export interface ProvisionedSandbox {
  sandboxId: string;
  providerRef: string;
}

export interface SandboxCommand {
  executable: string;
  args: string[];
  cwd?: string;
  timeoutMs?: number;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface HealthCheckResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
  errorCode?: string;
}

export interface SandboxAdapter {
  readonly key: SandboxAdapterKey;
  readonly displayName: string;
  readonly kind: "remote_vm" | "self_hosted";
  readonly envVarNames: Record<string, string>;
  requiredEnvVars(): string[];
  healthCheck(): Promise<HealthCheckResult>;
  provision(opts: SandboxProvisionOptions): Promise<ProvisionedSandbox>;
  destroy(sandboxId: string): Promise<void>;
  syncFiles(sandboxId: string, files: SandboxProjectFile[]): Promise<void>;
  runCommand(sandboxId: string, cmd: SandboxCommand): Promise<CommandResult>;
  getPreviewUrl(sandboxId: string, port: number): Promise<string>;
  snapshot(sandboxId: string): Promise<{ snapshotRef: string }>;
}

export interface SandboxAdapterConfig {
  id?: string | null;
  adapter_key: string;
  display_name?: string;
  kind?: string;
  is_enabled?: boolean;
  is_default?: boolean;
  credential_source?: string;
  env_var_names?: Record<string, string>;
  config?: Record<string, unknown>;
  health_status?: SandboxHealthStatus;
  last_health_check_at?: string | null;
}

export interface SandboxAdapterFactoryOptions {
  config?: Record<string, unknown>;
  env?: (key: string) => string | undefined;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export interface SandboxAdapterDeps {
  readonly env: (key: string) => string | undefined;
  readonly fetchImpl: FetchLike;
  readonly config: Record<string, unknown>;
  readonly timeoutMs: number;
}

export function asString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

export function asNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
