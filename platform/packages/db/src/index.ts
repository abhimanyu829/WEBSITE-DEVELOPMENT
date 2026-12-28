import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { LocalStore } from "./local";
import { SupabaseStore } from "./supabase";
import type { BaseStore } from "./base-store";

type StoreGlobal = typeof globalThis & {
  __getlayersStore?: BaseStore;
  __getlayersStoreKey?: string;
};

/**
 * Demo mode is on when ALLOW_DEMO_MODE=true, off when false, and otherwise
 * allowed only outside production. Matches apps/web/src/lib/env.ts.
 */
export function isDemoModeAllowed(): boolean {
  const flag = readEnv("ALLOW_DEMO_MODE")?.toLowerCase();
  if (flag === "true" || flag === "1") return true;
  if (flag === "false" || flag === "0") return false;
  // Fail closed by default: unset ALLOW_DEMO_MODE is demo only in explicitly
  // recognized development/test environments, never when NODE_ENV is absent.
  const nodeEnv = readEnv("NODE_ENV");
  return nodeEnv === "development" || nodeEnv === "test";
}

export function isSupabaseConfigured(): boolean {
  const url = readEnv("SUPABASE_URL") ?? readEnv("NEXT_PUBLIC_SUPABASE_URL");
  const key = readEnv("SUPABASE_SERVICE_ROLE_KEY");
  return Boolean(url && key && !url.includes("your-project") && !key.includes("your-"));
}

/**
 * Returns the configured production store (Supabase Postgres) or the
 * zero-config local JSON store for development/demo. In production set
 * ALLOW_DEMO_MODE=false (or omit it in NODE_ENV=production) so missing
 * credentials fail closed.
 */
export function getStore(): BaseStore {
  const g = globalThis as StoreGlobal;
  if (isSupabaseConfigured()) {
    const url = readEnv("SUPABASE_URL") ?? readEnv("NEXT_PUBLIC_SUPABASE_URL");
    const key = readEnv("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) throw new AppError("DEMO_DISABLED", "Supabase credentials are incomplete.", 503);
    const cacheKey = `supabase:${url}`;
    if (!g.__getlayersStore || g.__getlayersStoreKey !== cacheKey) {
      g.__getlayersStore = new SupabaseStore(url, key);
      g.__getlayersStoreKey = cacheKey;
    }
    return g.__getlayersStore;
  }
  if (!isDemoModeAllowed()) {
    throw new AppError(
      "DEMO_DISABLED",
      "Database is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, or explicitly enable ALLOW_DEMO_MODE=true for a demo environment.",
      503,
    );
  }
  const dataFile = readEnv("LOCAL_DATA_FILE") ?? "default";
  const cacheKey = `local:${dataFile}`;
  if (!g.__getlayersStore || g.__getlayersStoreKey !== cacheKey) {
    g.__getlayersStore = new LocalStore();
    g.__getlayersStoreKey = cacheKey;
  }
  return g.__getlayersStore;
}

export function resetStoreCache(): void {
  const g = globalThis as StoreGlobal;
  delete g.__getlayersStore;
  delete g.__getlayersStoreKey;
}

export * from "./base-store";
export * from "./seed";
export * from "./feature-policy";
export * from "./template-snapshots";
export { LocalStore } from "./local";
export { SupabaseStore } from "./supabase";
export type { BaseStore } from "./base-store";
