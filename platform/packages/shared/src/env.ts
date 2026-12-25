/**
 * The ONLY module in the monorepo allowed to read process.env.
 * It is exported as `@getlayers/shared/env` so browser bundles that import the
 * root `@getlayers/shared` never include environment access.
 */
export type RawEnv = Record<string, string | undefined>;

export function rawEnv(): RawEnv {
  return process.env;
}

export function readEnv(key: string): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  const value = process.env[key];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function readEnvBool(key: string, fallback: boolean): boolean {
  const value = readEnv(key)?.toLowerCase();
  if (value === undefined) return fallback;
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return fallback;
}

export function readEnvNumber(key: string, fallback: number): number {
  const value = readEnv(key);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
