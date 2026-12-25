import { getStore, type BaseStore } from "@getlayers/db";
import type { CustomProviderUsageStatus, CustomProviderUsageStatusRow } from "../types";

export interface RecordCustomProviderUsageInput {
  orgId: string;
  providerKey: string;
  modelId: string;
  requestId?: string | null;
  tokenInput?: number | null;
  tokenOutput?: number | null;
  costEstimate?: number | null;
  latencyMs?: number | null;
  status: CustomProviderUsageStatus;
  store?: BaseStore;
}

export async function recordCustomProviderUsage(input: RecordCustomProviderUsageInput): Promise<CustomProviderUsageStatusRow> {
  const store = input.store ?? getStore();
  const row = await store.insertRow("custom_provider_usage_events", {
    org_id: input.orgId,
    provider_key: input.providerKey,
    model_id: input.modelId,
    request_id: input.requestId ?? null,
    token_input: input.tokenInput ?? null,
    token_output: input.tokenOutput ?? null,
    cost_estimate: input.costEstimate ?? null,
    latency_ms: input.latencyMs ?? null,
    status: input.status,
  });
  return row as unknown as CustomProviderUsageStatusRow;
}

export async function listCustomProviderUsage(input: {
  orgId: string;
  providerKey?: string | null;
  limit?: number;
  store?: BaseStore;
}): Promise<CustomProviderUsageStatusRow[]> {
  const store = input.store ?? getStore();
  const filter: Record<string, unknown> = { org_id: input.orgId };
  if (input.providerKey) filter.provider_key = input.providerKey;
  return store.list<CustomProviderUsageStatusRow>("custom_provider_usage_events", filter, {
    orderBy: "created_at",
    ascending: false,
    limit: Math.min(Math.max(input.limit ?? 100, 1), 500),
  });
}
