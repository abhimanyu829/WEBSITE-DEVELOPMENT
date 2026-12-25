import { getStore, type BaseStore } from "@getlayers/db";
import type { CustomProviderConfig } from "../types";

export async function listProviders(store: BaseStore = getStore()): Promise<CustomProviderConfig[]> {
  return store.list<CustomProviderConfig>("custom_model_providers", {}, { orderBy: "created_at", ascending: true, limit: 500 });
}

export async function resolveProvider(providerKey: string, store: BaseStore = getStore()): Promise<CustomProviderConfig | null> {
  const key = providerKey.trim().toLowerCase();
  if (!key) return null;
  return store.getOne<CustomProviderConfig>("custom_model_providers", { provider_key: key });
}

export function toPublicModelIdentifier(providerKey: string, modelId: string): string {
  return `${providerKey}/${modelId}`;
}

export function parseCustomModelIdentifier(modelId: string): { providerKey: string; modelId: string; rawModelId: string } | null {
  const raw = String(modelId ?? "").trim();
  if (!raw) return null;
  const withoutPrefix = raw.startsWith("custom:") ? raw.slice("custom:".length) : raw;
  const slash = withoutPrefix.indexOf("/");
  if (slash <= 0 || slash >= withoutPrefix.length - 1) return null;
  const providerKey = withoutPrefix.slice(0, slash).trim().toLowerCase();
  const actualModelId = withoutPrefix.slice(slash + 1).trim();
  if (!providerKey || !actualModelId) return null;
  if (!/^[a-z0-9][a-z0-9_-]{1,48}$/.test(providerKey)) return null;
  return { providerKey, modelId: actualModelId, rawModelId: raw };
}
