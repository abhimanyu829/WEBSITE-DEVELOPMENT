import pino from "pino";
import { readEnv } from "@getlayers/shared/env";
import { getRequestContext } from "./request-context";

const level = readEnv("LOG_LEVEL") ?? "info";
const service = readEnv("SERVICE_NAME") ?? "getlayers";

export const logger = pino({
  level,
  base: { service },
  redact: {
    paths: [
      "*.authorization",
      "*.cookie",
      "*.password",
      "*.passwd",
      "*.secret",
      "*.token",
      "*.apiKey",
      "*.api_key",
      "*.accessToken",
      "*.refreshToken",
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers[\"x-api-key\"]",
      "req.headers[\"x-internal-secret\"]",
      "req.headers[\"x-cron-secret\"]",
      "headers.authorization",
      "headers.cookie",
    ],
    censor: "[redacted]",
  },
  formatters: {
    level: (label) => ({ level: label }),
  },
  mixin() {
    const store = getRequestContext();
    if (!store) return {};
    const fields: Record<string, unknown> = { requestId: store.requestId };
    for (const key of ["orgId", "userId", "projectId", "route", "task"] as const) {
      if (typeof store[key] === "string" && store[key]) fields[key] = store[key];
    }
    return fields;
  },
});

export type Logger = pino.Logger;

export function getLogger(component: string): Logger {
  return logger.child({ component });
}
