import { readEnv } from "@getlayers/shared/env";
import type { EnvLookup } from "../types";

/**
 * Presence-only environment probe. Values are never returned, logged or
 * serialised. Deliberately no getValue() helper exists in this package.
 */
export function isConfigured(envVarName: string, envLookup: EnvLookup = readEnv): boolean {
  const name = String(envVarName ?? "").trim();
  if (!/^[A-Z][A-Z0-9_]{2,80}$/.test(name)) return false;
  const value = envLookup(name);
  return typeof value === "string" && value.trim().length > 0;
}

export function envPresence(envVarNames: string[], envLookup: EnvLookup = readEnv): Array<{ name: string; configured: boolean }> {
  const seen = new Set<string>();
  const out: Array<{ name: string; configured: boolean }> = [];
  for (const raw of envVarNames) {
    const name = String(raw ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, configured: isConfigured(name, envLookup) });
  }
  return out;
}
