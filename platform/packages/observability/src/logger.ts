import pino from "pino";
import { readEnv } from "@getlayers/shared/env";
import { getRequestContext } from "./request-context";
import { redact } from "./redact";

const level = readEnv("LOG_LEVEL") ?? "info";
const service = readEnv("SERVICE_NAME") ?? "getlayers";

const REDACT_KEYS = [
  "authorization",
  "cookie",
  "password",
  "passwd",
  "secret",
  "token",
  "apiKey",
  "api_key",
  "accessToken",
  "refreshToken",
  "privateKey",
  "private_key",
  "signature",
  "email",
  "card",
];

const REDACT_PATHS = [
  ...REDACT_KEYS,
  ...REDACT_KEYS.map((k) => `*.${k}`),
  ...REDACT_KEYS.map((k) => `*.*.${k}`),
  ...REDACT_KEYS.map((k) => `*.*.*.${k}`),
  'req.headers["x-api-key"]',
  'req.headers["x-internal-secret"]',
  'req.headers["x-cron-secret"]',
  'headers["x-api-key"]',
  'headers["x-internal-secret"]',
  'headers["x-cron-secret"]',
  "headers.authorization",
  "headers.cookie",
];

export const logger = pino({
  level,
  base: { service },
  redact: {
    paths: REDACT_PATHS,
    censor: "[redacted]",
  },
  hooks: {
    logMethod(args, method) {
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] !== null && typeof args[i] === "object") {
          args[i] = redact(args[i]);
        }
      }
      return method.apply(this, args);
    },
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
