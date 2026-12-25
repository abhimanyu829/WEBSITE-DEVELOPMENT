import { runAdapterHealthCheck, type AdapterHealthOutcome } from "./health-checker";
import type { SandboxAdapter } from "../types";

export interface HealthSweepOptions {
  concurrency?: number;
}

/** Runs health checks for every supplied adapter (enabled ones are passed by the scheduler caller). */
export async function runAdapterHealthSweep(adapters: SandboxAdapter[], options: HealthSweepOptions = {}): Promise<AdapterHealthOutcome[]> {
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 16));
  const results: AdapterHealthOutcome[] = [];
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < adapters.length) {
      const index = cursor;
      cursor += 1;
      const adapter = adapters[index];
      if (!adapter) continue;
      results.push(await runAdapterHealthCheck(adapter));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, adapters.length) }, () => worker()));
  return results.sort((a, b) => a.adapterKey.localeCompare(b.adapterKey));
}

/** Interval scheduler helper (the worker owns the actual timer / BullMQ repeatable job). */
export function createHealthScheduler(input: {
  intervalMs?: number;
  run: () => Promise<unknown>;
  onError?: (error: unknown) => void;
}): { start: () => void; stop: () => void } {
  const intervalMs = input.intervalMs ?? 60_000;
  let timer: ReturnType<typeof setInterval> | null = null;
  return {
    start: () => {
      if (timer) return;
      timer = setInterval(() => {
        void input.run().catch((error) => input.onError?.(error));
      }, intervalMs);
      if (typeof timer.unref === "function") timer.unref();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
