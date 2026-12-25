import { readEnv } from "@getlayers/shared/env";

export type EnvLookup = (key: string) => string | undefined;

export interface EnvVarPresence {
  name: string;
  configured: boolean;
}

export interface AdapterEnvStatus {
  configured: boolean;
  vars: EnvVarPresence[];
  missing: string[];
}

/**
 * Presence-only env probe. Values are deliberately never returned, logged or
 * serialised so the admin panel can only ever show configured / not configured.
 */
export function checkEnvPresence(names: string[], envLookup: EnvLookup = readEnv): EnvVarPresence[] {
  const seen = new Set<string>();
  const out: EnvVarPresence[] = [];
  for (const raw of names) {
    const name = String(raw ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const value = envLookup(name);
    out.push({ name, configured: typeof value === "string" && value.trim().length > 0 });
  }
  return out;
}

export function adapterEnvStatus(names: string[], envLookup: EnvLookup = readEnv): AdapterEnvStatus {
  const vars = checkEnvPresence(names, envLookup);
  const missing = vars.filter((v) => !v.configured).map((v) => v.name);
  return { configured: missing.length === 0, vars, missing };
}

export function missingEnvVars(names: string[], envLookup: EnvLookup = readEnv): string[] {
  return adapterEnvStatus(names, envLookup).missing;
}

export function allEnvPresent(names: string[], envLookup: EnvLookup = readEnv): boolean {
  return adapterEnvStatus(names, envLookup).configured;
}

/** Reads a required secret for an adapter request; throws a safe error without the value. */
export function requireEnvValue(name: string, envLookup: EnvLookup = readEnv): string {
  const value = envLookup(name);
  if (typeof value !== "string" || value.trim().length === 0) {
    const error = new Error(`Required environment variable ${name} is not configured.`);
    (error as Error & { code?: string }).code = "PROVIDER_NOT_CONFIGURED";
    throw error;
  }
  return value.trim();
}
