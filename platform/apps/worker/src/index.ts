import { createServer, type Server } from "node:http";
import { Queue, Worker, type Job } from "bullmq";
import IORedis from "ioredis";
import { getLogger, initSentry, withRequestContext } from "@getlayers/observability";
import { env, type WorkerJobName } from "./env";
import { PRODUCTION_UPGRADE_JOB_ENDPOINTS } from "./jobs";

const logger = getLogger("worker");
initSentry({ dsn: env.sentryDsn, environment: env.sentryEnvironment, release: env.release, component: "worker" });

if (env.ignoredJobs.length > 0) {
  logger.warn({ ignoredJobs: env.ignoredJobs }, "ignoring unknown WORKER_JOBS entries");
}

type RedisStatus = "disabled" | "connecting" | "ok" | "error";
let redisStatus: RedisStatus = env.redisUrl ? "connecting" : "disabled";
let shuttingDown = false;
let scheduledTimer: NodeJS.Timeout | null = null;
let sandboxHealthTimer: NodeJS.Timeout | null = null;
let customProviderHealthTimer: NodeJS.Timeout | null = null;
const emailJobTimers = new Map<string, NodeJS.Timeout>();
const EMAIL_JOB_INTERVALS: Partial<Record<WorkerJobName, number>> = {
  "email-outbox-consumer": 30_000,
  "email-provider-health-check": 60_000,
  "email-automation-scheduler": 60_000,
  "email-domain-verify-poll": 300_000,
  "email-dlq-retry": 300_000,
  "email-suppression-cleanup": 21_600_000,
  "email-analytics-rollup": 86_400_000,
  "email-subscription-lifecycle": 86_400_000,
};

/** Typed job catalogue. Add new job names here (and in env.ts JOB_NAMES) before registering a processor. */
const JOB_ENDPOINTS: Record<WorkerJobName, string> = {
  "reconcile-billing": "/api/cron/reconcile",
  "reconcile-identity": "/api/cron/reconcile-identity",
  "retry-dlq-webhooks": "/api/cron/retry-webhooks",
  "sandbox-orphan-cleanup": "/api/cron/sandbox-cleanup",
  "security-alerts": "/api/cron/security-alerts",
  "preview-cleanup": "/api/cron/preview-cleanup",
  "termination-verify": "/api/cron/termination-verify",
  ...PRODUCTION_UPGRADE_JOB_ENDPOINTS,
};

const JOB_HANDLERS = Object.fromEntries(
  Object.entries(JOB_ENDPOINTS).map(([name, endpoint]) => [name, (job: { id?: string | undefined; name: string }) => runCronJob(job, endpoint)]),
) as Record<WorkerJobName, (job: { id?: string | undefined; name: string }) => Promise<unknown>>;

async function runCronJob(job: { id?: string | undefined; name: string }, endpoint: string): Promise<unknown> {
  const started = Date.now();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (env.cronSecret) headers.Authorization = `Bearer ${env.cronSecret}`;
  try {
    const response = await fetch(`${env.apiUrl}${endpoint}`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(120_000),
    });
    const text = await response.text();
    if (!response.ok) {
      logger.error({ job: job.name, jobId: job.id, status: response.status, durationMs: Date.now() - started }, "job failed");
      throw new Error(`Reconcile endpoint returned HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    logger.info({ job: job.name, jobId: job.id, status: response.status, durationMs: Date.now() - started }, "job completed");
    return { status: response.status, body: text.slice(0, 800) };
  } catch (error) {
    if (!(error instanceof Error && error.message.startsWith("Reconcile endpoint returned"))) {
      logger.error({ job: job.name, jobId: job.id, durationMs: Date.now() - started, err: error instanceof Error ? error.message : String(error) }, "job errored");
    }
    throw error;
  }
}

async function dispatchJob(job: { id?: string | undefined; name: string }): Promise<unknown> {
  return withRequestContext(
    async () => {
      const handler = JOB_HANDLERS[job.name as WorkerJobName];
      if (!handler) throw new Error(`Unknown job "${job.name}" — register it in JOB_HANDLERS first.`);
      return handler(job);
    },
    { ...(job.id ? { requestId: job.id } : {}), task: `job:${job.name}` },
  );
}

function startHealthServer(): Server {
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if ((url.pathname === "/health" || url.pathname === "/health/live" || url.pathname === "/health/ready") && req.method === "GET") {
        const ready = url.pathname === "/health/ready";
        const ok = !ready || redisStatus === "ok" || redisStatus === "disabled";
        const status = ok ? 200 : 503;
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(
          JSON.stringify({
            status: ok ? "ok" : "degraded",
            version: env.version,
            service: env.serviceName,
            checks: { redis: redisStatus, webApi: env.apiUrl },
            jobs: env.jobs,
            queue: env.redisUrl ? env.queueName : "in-process-scheduler",
            timestamp: new Date().toISOString(),
          }),
        );
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Not found. Try GET /health or /health/ready." }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Bad request." }));
    }
  });
  server.listen(env.healthPort, () => logger.info({ port: env.healthPort }, "worker health server listening"));
  return server;
}

async function runInProcessScheduler(): Promise<void> {
  logger.warn({ intervalMs: env.intervalMs, sandboxAdapterHealthIntervalMs: env.sandboxAdapterHealthIntervalMs, jobs: env.jobs }, "REDIS_URL not configured — using in-process scheduler (development fallback; configure Redis in production)");
  const hasHealthJob = env.jobs.includes("sandbox-adapter-health");
  const hasCustomProviderHealthJob = env.jobs.includes("custom-provider-health");
  const scheduledNames = env.jobs.filter((name) => name !== "sandbox-adapter-health" && name !== "custom-provider-health" && !EMAIL_JOB_INTERVALS[name]);
  for (const name of env.jobs) {
    const interval = EMAIL_JOB_INTERVALS[name];
    if (!interval) continue;
    const emailLoop = async () => {
      if (shuttingDown) return;
      try {
        await dispatchJob({ id: `local-${name}-${Date.now()}`, name });
      } catch {
        // logged in handler; keep the scheduler alive
      }
      if (!shuttingDown) emailJobTimers.set(name, setTimeout(() => void emailLoop(), interval));
    };
    emailJobTimers.set(name, setTimeout(() => void emailLoop(), interval));
  }
  const tick = async (names: readonly WorkerJobName[]) => {
    if (shuttingDown) return;
    for (const name of names) {
      if (shuttingDown) break;
      try {
        await dispatchJob({ id: `local-${Date.now()}`, name });
      } catch {
        // logged in handler; keep the scheduler alive
      }
    }
  };
  if (env.runOnStartup) await tick(env.jobs);
  const healthLoop = async () => {
    if (shuttingDown) return;
    try {
      await dispatchJob({ id: `local-health-${Date.now()}`, name: "sandbox-adapter-health" });
    } catch {
      // logged in handler; keep the scheduler alive
    }
    if (!shuttingDown) sandboxHealthTimer = setTimeout(() => void healthLoop(), env.sandboxAdapterHealthIntervalMs);
  };
  if (hasHealthJob) sandboxHealthTimer = setTimeout(() => void healthLoop(), env.sandboxAdapterHealthIntervalMs);
  const customProviderHealthLoop = async () => {
    if (shuttingDown) return;
    try {
      await dispatchJob({ id: `local-cp-health-${Date.now()}`, name: "custom-provider-health" });
    } catch {
      // logged in handler; keep the scheduler alive
    }
    if (!shuttingDown) customProviderHealthTimer = setTimeout(() => void customProviderHealthLoop(), env.customProviderHealthIntervalMs);
  };
  if (hasCustomProviderHealthJob) customProviderHealthTimer = setTimeout(() => void customProviderHealthLoop(), env.customProviderHealthIntervalMs);
  const loop = async () => {
    if (shuttingDown) return;
    await tick(scheduledNames);
    if (!shuttingDown) scheduledTimer = setTimeout(() => void loop(), env.intervalMs);
  };
  scheduledTimer = setTimeout(() => void loop(), env.intervalMs);
  await new Promise<void>((resolve) => {
    const stop = () => {
      shuttingDown = true;
      if (scheduledTimer) clearTimeout(scheduledTimer);
      if (sandboxHealthTimer) clearTimeout(sandboxHealthTimer);
      if (customProviderHealthTimer) clearTimeout(customProviderHealthTimer);
      for (const timer of emailJobTimers.values()) clearTimeout(timer);
      emailJobTimers.clear();
      resolve();
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  });
}

async function runQueueMode(): Promise<void> {
  const redisUrl = env.redisUrl;
  if (!redisUrl) throw new Error("runQueueMode requires REDIS_URL");
  const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null, enableReadyCheck: false });
  connection.on("ready", () => {
    redisStatus = "ok";
    logger.info({ queue: env.queueName }, "redis connected");
  });
  connection.on("error", (error: Error) => {
    redisStatus = "error";
    logger.error({ err: error.message }, "redis connection error");
  });

  const queue = new Queue(env.queueName, { connection });
  const worker = new Worker(
    env.queueName,
    async (job: Job) => dispatchJob({ id: job.id ?? undefined, name: job.name }),
    { connection, concurrency: env.concurrency },
  );
  worker.on("completed", (job) => logger.info({ jobId: job.id, job: job.name, queue: env.queueName }, "queue job completed"));
  worker.on("failed", (job, error) => logger.error({ jobId: job?.id, job: job?.name, attemptsMade: job?.attemptsMade, err: error.message }, "queue job failed"));
  worker.on("error", (error) => logger.error({ err: error.message }, "queue worker error"));

  for (const name of env.jobs) {
    const everyMs = EMAIL_JOB_INTERVALS[name] ?? (name === "sandbox-adapter-health" ? env.sandboxAdapterHealthIntervalMs : name === "custom-provider-health" ? env.customProviderHealthIntervalMs : env.intervalMs);
    await queue.upsertJobScheduler(
      `scheduler-${name}`,
      { every: everyMs },
      {
        name,
        data: { scheduledBy: "scheduler" },
        opts: {
          removeOnComplete: { count: 50 },
          removeOnFail: { count: 100 },
          attempts: 3,
          backoff: { type: "exponential", delay: 30_000 },
        },
      },
    );
    if (env.runOnStartup) {
      await queue.add(name, { scheduledBy: "startup" }, { jobId: `startup-${name}-${Date.now()}`, removeOnComplete: { count: 20 }, removeOnFail: { count: 50 } });
    }
  }
  logger.info({ queue: env.queueName, jobs: env.jobs, intervalMs: env.intervalMs, concurrency: env.concurrency }, "queue worker started");

  await new Promise<void>((resolve) => {
    const stop = () => {
      shuttingDown = true;
      resolve();
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  });

  logger.info("graceful shutdown: draining active jobs");
  await worker.close();
  await queue.close();
  await connection.quit().catch(() => connection.disconnect());
}

async function main(): Promise<void> {
  logger.info({ version: env.version, nodeEnv: env.nodeEnv, jobs: env.jobs, mode: env.redisUrl ? "queue" : "in-process", runOnce: env.runOnce }, "worker starting");

  if (env.runOnce) {
    for (const name of env.jobs) {
      await dispatchJob({ id: `run-once-${name}-${Date.now()}`, name });
    }
    logger.info("WORKER_RUN_ONCE=true — completed one pass and exiting");
    return;
  }

  const healthServer = startHealthServer();
  try {
    if (env.redisUrl) await runQueueMode();
    else await runInProcessScheduler();
  } finally {
    await new Promise<void>((resolve) => healthServer.close(() => resolve()));
    logger.info("worker stopped");
  }
}

void main().catch((error: unknown) => {
  logger.error({ err: error instanceof Error ? error.message : String(error) }, "worker crashed");
  process.exit(1);
});
