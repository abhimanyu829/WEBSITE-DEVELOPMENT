import { z } from "zod";
import { parseEnv } from "@getlayers/config/env";
import { rawEnv } from "@getlayers/shared/env";

const emptyToUndefined = (value: unknown): unknown => (typeof value === "string" && value.trim() === "" ? undefined : value);
const optStr = z.preprocess(emptyToUndefined, z.string().optional());
const optUrl = z.preprocess(emptyToUndefined, z.string().url().optional());

const mcpEnvSchema = z
  .object({
    NODE_ENV: z.preprocess(emptyToUndefined, z.enum(["development", "test", "production"]).default("development")),
    ALLOW_DEMO_MODE: z.preprocess(emptyToUndefined, z.string().optional()),
    MCP_PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(3001)),
    GETLAYERS_API_URL: z.preprocess(emptyToUndefined, z.string().url().default("http://localhost:3000")),
    MCP_INTERNAL_SECRET: optStr,
    LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(["debug", "info", "warn", "error"]).default("info")),
    SERVICE_NAME: z.preprocess(emptyToUndefined, z.string().default("getlayers-mcp")),
    SENTRY_DSN: optUrl,
    SENTRY_ENVIRONMENT: optStr,
    SENTRY_RELEASE: optStr,
    GIT_SHA: optStr,
    VERCEL_GIT_COMMIT_SHA: optStr,
  })
  .superRefine((value, ctx) => {
    const demo = value.NODE_ENV !== "production" && (value.ALLOW_DEMO_MODE === undefined ? true : value.ALLOW_DEMO_MODE === "true");
    if (!demo && !value.MCP_INTERNAL_SECRET) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["MCP_INTERNAL_SECRET"], message: "required outside demo mode (shared secret with apps/web)" });
    }
    if (!demo && !value.GETLAYERS_API_URL.startsWith("https://")) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["GETLAYERS_API_URL"], message: "must use https:// outside demo mode" });
    }
  })
  .transform((value) => ({
    nodeEnv: value.NODE_ENV,
    port: value.MCP_PORT,
    apiUrl: value.GETLAYERS_API_URL.replace(/\/$/, ""),
    internalSecret: value.MCP_INTERNAL_SECRET ?? "",
    logLevel: value.LOG_LEVEL,
    serviceName: value.SERVICE_NAME,
    sentryDsn: value.SENTRY_DSN,
    sentryEnvironment: value.SENTRY_ENVIRONMENT ?? value.NODE_ENV,
    release: value.SENTRY_RELEASE ?? value.GIT_SHA ?? value.VERCEL_GIT_COMMIT_SHA ?? "dev",
    version: value.VERCEL_GIT_COMMIT_SHA ?? value.GIT_SHA ?? "dev",
  }));

export type McpEnv = z.infer<typeof mcpEnvSchema>;
export const env: McpEnv = parseEnv(mcpEnvSchema, "mcp", rawEnv());
