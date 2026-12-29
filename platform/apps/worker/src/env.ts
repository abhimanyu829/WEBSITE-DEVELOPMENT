import { z } from "zod";
import { parseEnv } from "@getlayers/config/env";
import { rawEnv } from "@getlayers/shared/env";

const emptyToUndefined = (value: unknown): unknown => (typeof value === "string" && value.trim() === "" ? undefined : value);
const optStr = z.preprocess(emptyToUndefined, z.string().optional());
const optUrl = z.preprocess(emptyToUndefined, z.string().url().optional());

const boolFromEnv = z.preprocess((value) => {
  const normalized = emptyToUndefined(value);
  if (typeof normalized !== "string") return normalized;
  const lower = normalized.toLowerCase();
  if (["true", "1", "yes", "on"].includes(lower)) return true;
  if (["false", "0", "no", "off"].includes(lower)) return false;
  return undefined;
}, z.boolean().optional());

export const JOB_NAMES = [
  "reconcile-billing",
  "reconcile-identity",
  "retry-dlq-webhooks",
  "sandbox-orphan-cleanup",
  "security-alerts",
  "preview-cleanup",
  "termination-verify",
  "sandbox-adapter-health",
  "server-health-poll",
  "tunnel-health-check",
  "subdomain-tunnel-sync",
  "load-balancer-rebalance",
  "custom-provider-health",
  "admin-access-attempts-cleanup",
  "invoice-retry",
  "invoice-reconcile",
  "studio-sandbox-provision",
  "studio-index-rebuild",
  "studio-sandbox-heartbeat",
  "email-outbox-consumer",
  "email-provider-health-check",
  "email-domain-verify-poll",
  "email-automation-scheduler",
  "email-analytics-rollup",
  "email-dlq-retry",
  "email-suppression-cleanup",
  "email-subscription-lifecycle",
] as const;
export type WorkerJobName = (typeof JOB_NAMES)[number];

const workerEnvSchema = z
  .object({
    NODE_ENV: z.preprocess(emptyToUndefined, z.enum(["development", "test", "production"]).default("development")),
    ALLOW_DEMO_MODE: z.preprocess(emptyToUndefined, z.string().optional()),
    GETLAYERS_API_URL: z.preprocess(emptyToUndefined, z.string().url().default("http://localhost:3000")),
    CRON_SECRET: optStr,
    REDIS_URL: optUrl,
    WORKER_HEALTH_PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(3002)),
    WORKER_INTERVAL_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(30_000).default(300_000)),
    WORKER_SANDBOX_ADAPTER_HEALTH_INTERVAL_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(5_000).default(60_000)),
    WORKER_CUSTOM_PROVIDER_HEALTH_INTERVAL_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(5_000).default(60_000)),
    WORKER_RUN_ONCE: boolFromEnv,
    WORKER_RUN_ON_STARTUP: boolFromEnv,
    WORKER_JOBS: z.preprocess(emptyToUndefined, z.string().default("reconcile-billing,reconcile-identity,retry-dlq-webhooks,sandbox-orphan-cleanup,security-alerts,preview-cleanup,termination-verify,sandbox-adapter-health,server-health-poll,tunnel-health-check,subdomain-tunnel-sync,load-balancer-rebalance,custom-provider-health,admin-access-attempts-cleanup,invoice-retry,invoice-reconcile,studio-sandbox-provision,studio-index-rebuild,studio-sandbox-heartbeat,email-outbox-consumer,email-provider-health-check,email-domain-verify-poll,email-automation-scheduler,email-analytics-rollup,email-dlq-retry,email-suppression-cleanup,email-subscription-lifecycle")),
    WORKER_QUEUE_NAME: z.preprocess(emptyToUndefined, z.string().default("getlayers-jobs")),
    WORKER_CONCURRENCY: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(20).default(2)),
    LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(["debug", "info", "warn", "error"]).default("info")),
    SERVICE_NAME: z.preprocess(emptyToUndefined, z.string().default("getlayers-worker")),
    SENTRY_DSN: optUrl,
    SENTRY_ENVIRONMENT: optStr,
    SENTRY_RELEASE: optStr,
    GIT_SHA: optStr,
    VERCEL_GIT_COMMIT_SHA: optStr,
  })
  .superRefine((value, ctx) => {
    const production = value.NODE_ENV === "production";
    if (production && value.ALLOW_DEMO_MODE !== undefined && value.ALLOW_DEMO_MODE.toLowerCase() !== "false") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ALLOW_DEMO_MODE"], message: "ALLOW_DEMO_MODE cannot be enabled in production" });
    }
    const demo = production ? false : value.ALLOW_DEMO_MODE === undefined ? value.NODE_ENV !== "production" : !["false", "0", "no", "off"].includes(value.ALLOW_DEMO_MODE.toLowerCase());
    if (!demo) {
      if (!value.REDIS_URL) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["REDIS_URL"], message: "required outside demo mode" });
      if (!value.CRON_SECRET) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["CRON_SECRET"], message: "required outside demo mode" });
    }
    try {
      const api = new URL(value.GETLAYERS_API_URL);
      if (production && api.protocol !== "https:") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["GETLAYERS_API_URL"], message: "must use https in production" });
      }
      if (!production && api.protocol === "http:" && !["localhost", "127.0.0.1", "::1", "[::1]"].includes(api.hostname)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["GETLAYERS_API_URL"], message: "http is only allowed for localhost outside production" });
      }
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["GETLAYERS_API_URL"], message: "must be a valid URL" });
    }
  })
  .transform((value) => {
    const requestedJobs = value.WORKER_JOBS.split(",")
      .map((job) => job.trim())
      .filter(Boolean)
      .map((job) => (job === "reconcile" ? "reconcile-billing" : job));
    const jobs: WorkerJobName[] = [];
    const ignoredJobs: string[] = [];
    for (const job of requestedJobs) {
      if ((JOB_NAMES as readonly string[]).includes(job)) {
        if (!jobs.includes(job as WorkerJobName)) jobs.push(job as WorkerJobName);
      } else {
        ignoredJobs.push(job);
      }
    }
    return {
      nodeEnv: value.NODE_ENV,
      isDemoMode: value.NODE_ENV === "production" ? false : value.ALLOW_DEMO_MODE === undefined ? true : !["false", "0", "no", "off"].includes(value.ALLOW_DEMO_MODE.toLowerCase()),
      apiUrl: value.GETLAYERS_API_URL.replace(/\/$/, ""),
      cronSecret: value.CRON_SECRET ?? "",
      redisUrl: value.REDIS_URL,
      healthPort: value.WORKER_HEALTH_PORT,
      intervalMs: value.WORKER_INTERVAL_MS,
      sandboxAdapterHealthIntervalMs: value.WORKER_SANDBOX_ADAPTER_HEALTH_INTERVAL_MS,
      customProviderHealthIntervalMs: value.WORKER_CUSTOM_PROVIDER_HEALTH_INTERVAL_MS,
      runOnce: value.WORKER_RUN_ONCE ?? false,
      runOnStartup: value.WORKER_RUN_ON_STARTUP ?? false,
      jobs: jobs.length > 0 ? jobs : (["reconcile-billing", "reconcile-identity", "retry-dlq-webhooks", "sandbox-orphan-cleanup", "security-alerts", "preview-cleanup", "termination-verify", "sandbox-adapter-health", "server-health-poll", "tunnel-health-check", "subdomain-tunnel-sync", "load-balancer-rebalance", "custom-provider-health", "admin-access-attempts-cleanup", "invoice-retry", "invoice-reconcile", "studio-sandbox-provision", "studio-index-rebuild", "studio-sandbox-heartbeat", "email-outbox-consumer", "email-provider-health-check", "email-domain-verify-poll", "email-automation-scheduler", "email-analytics-rollup", "email-dlq-retry", "email-suppression-cleanup", "email-subscription-lifecycle"] as WorkerJobName[]),
      ignoredJobs,
      queueName: value.WORKER_QUEUE_NAME,
      concurrency: value.WORKER_CONCURRENCY,
      logLevel: value.LOG_LEVEL,
      serviceName: value.SERVICE_NAME,
      sentryDsn: value.SENTRY_DSN,
      sentryEnvironment: value.SENTRY_ENVIRONMENT ?? value.NODE_ENV,
      release: value.SENTRY_RELEASE ?? value.GIT_SHA ?? value.VERCEL_GIT_COMMIT_SHA ?? "dev",
      version: value.VERCEL_GIT_COMMIT_SHA ?? value.GIT_SHA ?? "dev",
    };
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export const env: WorkerEnv = parseEnv(workerEnvSchema, "worker", rawEnv());
