import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { adapterEnvStatus, type AdapterEnvStatus, type EnvLookup } from "./env/env-checker";
import { createDaytonaAdapter, DAYTONA_ENV_VAR_NAMES } from "./adapters/daytona";
import { createE2bAdapter, E2B_ENV_VAR_NAMES } from "./adapters/e2b";
import { createGvisorSelfHostedAdapter, GVISOR_ENV_VAR_NAMES } from "./adapters/gvisor-self-hosted";
import { createModalAdapter, modalSuggestedConfig, MODAL_ENV_VAR_NAMES } from "./adapters/modal";
import { defaultFetch } from "./adapters/http-adapter";
import type {
  SandboxAdapter,
  SandboxAdapterConfig,
  SandboxAdapterFactoryOptions,
  SandboxAdapterKey,
  SandboxHealthStatus,
  FetchLike,
} from "./types";

export interface AdapterDefinition {
  key: SandboxAdapterKey;
  displayName: string;
  kind: "remote_vm" | "self_hosted";
  envVarNames: Record<string, string>;
  defaultConfig: Record<string, unknown>;
  description: string;
}

export const ADAPTER_DEFINITIONS: readonly AdapterDefinition[] = [
  {
    key: "e2b",
    displayName: "E2B",
    kind: "remote_vm",
    envVarNames: { ...E2B_ENV_VAR_NAMES },
    defaultConfig: { apiBase: "https://api.e2b.dev", template: "base" },
    description: "Firecracker microVM sandboxes through E2B.",
  },
  {
    key: "daytona",
    displayName: "Daytona",
    kind: "remote_vm",
    envVarNames: { ...DAYTONA_ENV_VAR_NAMES },
    defaultConfig: { apiBase: "https://app.daytona.io/api" },
    description: "Daytona isolated dev environments for builds and previews.",
  },
  {
    key: "modal",
    displayName: "Modal",
    kind: "remote_vm",
    envVarNames: { ...MODAL_ENV_VAR_NAMES },
    defaultConfig: { apiBase: "https://api.modal.com/v1", appName: "abhibhideveloper-sandbox", region: "us" },
    description: "Compute-heavy builds and long-running sandboxes via Modal.",
  },
  {
    key: "gvisor_self_hosted",
    displayName: "Self-hosted gVisor",
    kind: "self_hosted",
    envVarNames: { ...GVISOR_ENV_VAR_NAMES },
    defaultConfig: {},
    description: "Self-hosted gVisor sandbox service over authenticated HTTP.",
  },
] as const;

const KEYS = ADAPTER_DEFINITIONS.map((d) => d.key);

export function isSandboxAdapterKey(value: string): value is SandboxAdapterKey {
  return (KEYS as string[]).includes(value);
}

export function getAdapterDefinition(key: string): AdapterDefinition | null {
  return ADAPTER_DEFINITIONS.find((d) => d.key === key) ?? null;
}

export function requiredEnvVarsFor(key: SandboxAdapterKey): string[] {
  return Object.values(getAdapterDefinition(key)?.envVarNames ?? {});
}

export function resolveAdapterEnvStatus(key: string, envLookup: EnvLookup = readEnv): AdapterEnvStatus {
  return adapterEnvStatus(requiredEnvVarsFor(key as SandboxAdapterKey), envLookup);
}

/** Presence-only projection safe to return from admin APIs (never includes env values). */
export function projectAdapterConfig(row: SandboxAdapterConfig, envLookup: EnvLookup = readEnv): Record<string, unknown> {
  const key = row.adapter_key;
  const def = getAdapterDefinition(key);
  const envStatus = resolveAdapterEnvStatus(key, envLookup);
  const config = { ...(def?.defaultConfig ?? {}), ...(row.config ?? {}) };
  if (key === "modal") {
    config.appName = typeof config.appName === "string" ? config.appName : envLookup("MODAL_APP_NAME") ?? "abhibhideveloper-sandbox";
    config.region = typeof config.region === "string" ? config.region : envLookup("MODAL_REGION") ?? "us";
  }
  return {
    id: row.id ?? null,
    adapterKey: key,
    adapter_key: key,
    displayName: row.display_name ?? def?.displayName ?? key,
    display_name: row.display_name ?? def?.displayName ?? key,
    kind: row.kind ?? def?.kind ?? "remote_vm",
    description: def?.description ?? "",
    isEnabled: row.is_enabled === true,
    is_enabled: row.is_enabled === true,
    isDefault: row.is_default === true,
    is_default: row.is_default === true,
    credentialSource: row.credential_source ?? "env",
    credential_source: row.credential_source ?? "env",
    envVarNames: row.env_var_names ?? def?.envVarNames ?? {},
    env_var_names: row.env_var_names ?? def?.envVarNames ?? {},
    envStatus,
    envConfigured: envStatus.configured,
    env_configured: envStatus.configured,
    canEnable: envStatus.configured,
    healthStatus: (row.health_status ?? "unknown") as SandboxHealthStatus,
    health_status: (row.health_status ?? "unknown") as SandboxHealthStatus,
    lastHealthCheckAt: row.last_health_check_at ?? null,
    last_health_check_at: row.last_health_check_at ?? null,
    config,
  };
}

export function createSandboxAdapter(key: string, options: SandboxAdapterFactoryOptions = {}): SandboxAdapter {
  if (!isSandboxAdapterKey(key)) throw new AppError("VALIDATION_ERROR", `Unknown sandbox adapter "${key}".`, 400);
  const env = options.env ?? readEnv;
  const def = getAdapterDefinition(key);
  const safeOptions = { ...(options.config ?? {}) };
  if (key === "e2b" || key === "daytona" || key === "modal") {
    // Provider endpoints are fixed by the platform, never by admin-editable config.
    delete safeOptions.apiBase;
    delete safeOptions.baseUrl;
    delete safeOptions.endpoint;
  }
  const baseConfig = { ...(def?.defaultConfig ?? {}), ...safeOptions };
  const deps = {
    env,
    fetchImpl: options.fetchImpl ?? defaultFetch(),
    config: key === "modal" ? { ...baseConfig, ...modalSuggestedConfig(env) } : baseConfig,
    timeoutMs: options.timeoutMs ?? 15_000,
  };
  switch (key) {
    case "e2b":
      return createE2bAdapter(deps);
    case "daytona":
      return createDaytonaAdapter(deps);
    case "modal":
      return createModalAdapter(deps);
    case "gvisor_self_hosted":
      return createGvisorSelfHostedAdapter(deps);
  }
}

export function assertCanEnableAdapter(key: string, envLookup: EnvLookup = readEnv): AdapterEnvStatus {
  const status = resolveAdapterEnvStatus(key, envLookup);
  if (!status.configured) {
    throw new AppError(
      "PROVIDER_NOT_CONFIGURED",
      `Cannot enable ${key}: missing environment variables ${status.missing.join(", ")}.`,
      409,
      { code: "PROVIDER_NOT_CONFIGURED", adapterKey: key, missingEnvVars: status.missing },
    );
  }
  return status;
}

export interface RegistrySelectionInput {
  rows: SandboxAdapterConfig[];
  envLookup?: EnvLookup;
  /** Optional explicit adapter key requested by admin simulation (still health/plan gated by caller). */
  preferredKey?: string | null;
}

export interface RegistrySelectionResult {
  adapter: SandboxAdapterConfig | null;
  candidates: SandboxAdapterConfig[];
  reason: string;
}

/** Enabled AND healthy adapters only; `down`/`unknown`/disabled rows are excluded from routing. */
export function listEnabledHealthyAdapters(rows: SandboxAdapterConfig[]): SandboxAdapterConfig[] {
  return rows.filter((row) => row.is_enabled === true && row.health_status === "healthy");
}

export function getActiveAdapter(input: RegistrySelectionInput): RegistrySelectionResult {
  const candidates = listEnabledHealthyAdapters(input.rows);
  if (input.preferredKey) {
    const preferred = candidates.find((row) => row.adapter_key === input.preferredKey);
    if (preferred) return { adapter: preferred, candidates, reason: "preferred_adapter" };
  }
  const defaultRow = candidates.find((row) => row.is_default === true);
  if (defaultRow) return { adapter: defaultRow, candidates, reason: "default_adapter" };
  return { adapter: candidates[0] ?? null, candidates, reason: candidates.length > 0 ? "first_healthy_enabled" : "no_healthy_adapter" };
}

/** At most one default: normalises a desired default key across the adapter rows. */
export function applyDefaultFlag(rows: SandboxAdapterConfig[], defaultKey: string | null): Array<{ adapter_key: string; is_default: boolean }> {
  return rows.map((row) => ({ adapter_key: row.adapter_key, is_default: defaultKey !== null && row.adapter_key === defaultKey }));
}

export type { SandboxAdapterFactoryOptions, FetchLike };
