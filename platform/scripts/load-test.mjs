#!/usr/bin/env node
/**
 * Lightweight load test (no extra dependencies) for the Phase 12 capacity
 * baseline. Configure with env:
 *   TARGET_URL (default http://127.0.0.1:3000)
 *   DURATION_SECONDS (default 20), CONCURRENCY (default 20)
 *   LOAD_PATHS (comma separated, default /health,/health/ready)
 * Exits non-zero when error rate > 1% or p95 latency > 2000 ms.
 */
const base = (process.env.TARGET_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const durationMs = Math.max(3000, Number(process.env.DURATION_SECONDS || 20) * 1000);
const concurrency = Math.max(1, Math.min(500, Number(process.env.CONCURRENCY || 20)));
const paths = (process.env.LOAD_PATHS || "/health,/health/ready").split(",").map((p) => p.trim()).filter(Boolean);

const latencies = [];
let ok = 0;
let failed = 0;
let cursor = 0;
const deadline = Date.now() + durationMs;

async function worker() {
  while (Date.now() < deadline) {
    const path = paths[cursor++ % paths.length];
    const started = performance.now();
    try {
      const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(10_000) });
      await response.arrayBuffer();
      if (response.ok) ok += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
    latencies.push(performance.now() - started);
  }
}

const startedAt = Date.now();
await Promise.all(Array.from({ length: concurrency }, () => worker()));
const elapsedSec = (Date.now() - startedAt) / 1000;
latencies.sort((a, b) => a - b);
const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor((latencies.length - 1) * p))] || 0;
const total = ok + failed;
const summary = {
  target: base,
  paths,
  concurrency,
  durationSeconds: Number(elapsedSec.toFixed(2)),
  requests: total,
  ok,
  failed,
  errorRatePct: total > 0 ? Number(((failed / total) * 100).toFixed(2)) : 100,
  rps: Number((total / elapsedSec).toFixed(1)),
  latencyMs: { p50: Math.round(pct(0.5)), p95: Math.round(pct(0.95)), p99: Math.round(pct(0.99)), max: Math.round(latencies[latencies.length - 1] || 0) },
};
console.log(JSON.stringify({ loadTest: summary }, null, 2));
if (summary.errorRatePct > 1 || summary.latencyMs.p95 > 2000 || total < 10) {
  console.error("Load test FAILED: thresholds (errorRate<=1%, p95<=2000ms) not met.");
  process.exit(1);
}
console.log("Load test PASSED: thresholds met.");
