export interface HealthSchedulerHandle {
  start: () => void;
  stop: () => void;
}

/** 60-second periodic scheduler used by callers/workers; the worker job is the production owner. */
export function createProviderHealthScheduler(input: {
  intervalMs?: number;
  run: () => Promise<unknown>;
  onError?: (error: unknown) => void;
}): HealthSchedulerHandle {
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
