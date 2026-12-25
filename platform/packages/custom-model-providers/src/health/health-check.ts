import { getStore, type BaseStore } from "@getlayers/db";
import type {
  CustomProviderConfig,
  CustomProviderHealthEventRow,
  CustomProviderHealthStatus,
  CustomProviderRuntimeDeps,
  CustomProviderTestResult,
} from "../types";
import { testProviderConnection } from "../connection/test-connection";

export interface ProviderHealthCheckOutcome {
  status: CustomProviderHealthStatus;
  result: CustomProviderTestResult;
  checkedAt: string;
  event: CustomProviderHealthEventRow;
}

export async function runProviderHealthCheck(
  config: CustomProviderConfig,
  deps: CustomProviderRuntimeDeps = {},
): Promise<ProviderHealthCheckOutcome> {
  const result = await testProviderConnection(config, deps);
  const checkedAt = new Date().toISOString();
  const status: CustomProviderHealthStatus = result.ok ? (result.latencyMs > Math.max(10_000, Number(config.timeout_ms ?? 60_000) / 2) ? "degraded" : "healthy") : "down";
  const event: CustomProviderHealthEventRow = {
    provider_key: config.provider_key,
    event_type: "health_check",
    success: result.ok,
    latency_ms: Math.round(result.latencyMs),
    http_status: result.httpStatus ?? null,
    error_code: result.errorCode ?? null,
    error_message: result.error ?? null,
    metadata: { status },
  };
  return { status, result, checkedAt, event };
}

export async function recordProviderHealthEvent(event: CustomProviderHealthEventRow, store: BaseStore = getStore()): Promise<CustomProviderHealthEventRow> {
  const row = await store.insertRow("custom_provider_health_events", {
    ...event,
    metadata: event.metadata ?? {},
  });
  return row as unknown as CustomProviderHealthEventRow;
}
