import type { z } from "zod";
import { rawEnv } from "@getlayers/shared/env";

export interface EnvParseIssue {
  key: string;
  message: string;
}

export class EnvValidationError extends Error {
  readonly issues: EnvParseIssue[];
  constructor(label: string, issues: EnvParseIssue[]) {
    super(`[env:${label}] Invalid environment:\n${issues.map((issue) => `  - ${issue.key}: ${issue.message}`).join("\n")}`);
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

/**
 * Validates process.env (or a supplied source) with a Zod schema. Every app
 * calls this from its own env.ts at startup/build so a missing required
 * variable fails fast with an actionable message.
 */
export function parseEnv<T extends z.ZodTypeAny>(schema: T, label: string, source: Record<string, string | undefined> = rawEnv()): z.infer<T> {
  const result = schema.safeParse(source);
  if (result.success) return result.data as z.infer<T>;
  const issues: EnvParseIssue[] = result.error.issues.map((issue) => ({
    key: issue.path.join(".") || "env",
    message: issue.message,
  }));
  throw new EnvValidationError(label, issues);
}

export function isProductionRuntime(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV === "production";
}

export function isDemoAllowed(env: Record<string, string | undefined>): boolean {
  const flag = env.ALLOW_DEMO_MODE?.trim().toLowerCase();
  if (flag === "true" || flag === "1") return true;
  if (flag === "false" || flag === "0") return false;
  return env.NODE_ENV !== "production";
}
