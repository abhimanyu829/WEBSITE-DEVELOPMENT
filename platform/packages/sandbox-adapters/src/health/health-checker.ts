import type { SandboxAdapter, SandboxHealthStatus } from "../types";

export interface AdapterHealthOutcome {
  adapterKey: string;
  ok: boolean;
  status: SandboxHealthStatus;
  latencyMs: number;
  error?: string;
  errorCode?: string;
}

export async function runAdapterHealthCheck(adapter: SandboxAdapter): Promise<AdapterHealthOutcome> {
  const started = Date.now();
  try {
    const result = await adapter.healthCheck();
    const status: SandboxHealthStatus = result.ok ? (result.latencyMs > 10_000 ? "degraded" : "healthy") : "down";
    return {
      adapterKey: adapter.key,
      ok: result.ok,
      status,
      latencyMs: result.latencyMs,
      ...(result.error ? { error: result.error } : {}),
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
    };
  } catch (error) {
    const maybe = error as { code?: string; message?: string };
    return {
      adapterKey: adapter.key,
      ok: false,
      status: "down",
      latencyMs: Date.now() - started,
      error: maybe?.message ? String(maybe.message).slice(0, 200) : "Health check failed.",
      errorCode: maybe?.code ? String(maybe.code) : "PROVIDER_ERROR",
    };
  }
}

export async function runAdapterProvisionTest(adapter: SandboxAdapter): Promise<{
  ok: boolean;
  latencyMs: number;
  provisionLatencyMs: number;
  destroyLatencyMs: number;
  sandboxId?: string;
  error?: string;
  errorCode?: string;
}> {
  const started = Date.now();
  let sandboxId: string | null = null;
  const provisionStarted = Date.now();
  try {
    const provisioned = await adapter.provision({
      orgId: "00000000-0000-4000-8000-000000000000",
      projectId: "00000000-0000-4000-8000-000000000000",
      ttlSeconds: 60,
      resources: { cpuCores: 1, memoryMb: 256 },
    });
    sandboxId = provisioned.sandboxId;
    const provisionLatencyMs = Date.now() - provisionStarted;
    const destroyStarted = Date.now();
    await adapter.destroy(provisioned.sandboxId);
    const destroyLatencyMs = Date.now() - destroyStarted;
    return { ok: true, latencyMs: Date.now() - started, provisionLatencyMs, destroyLatencyMs, sandboxId };
  } catch (error) {
    const maybe = error as { code?: string; message?: string };
    // Best-effort cleanup; failures are reported via errorCode and never mask the original error.
    if (sandboxId) await adapter.destroy(sandboxId).catch(() => undefined);
    return {
      ok: false,
      latencyMs: Date.now() - started,
      provisionLatencyMs: Date.now() - provisionStarted,
      destroyLatencyMs: 0,
      ...(sandboxId ? { sandboxId } : {}),
      error: maybe?.message ? String(maybe.message).slice(0, 200) : "Provision test failed.",
      errorCode: maybe?.code ? String(maybe.code) : "PROVIDER_ERROR",
    };
  }
}
