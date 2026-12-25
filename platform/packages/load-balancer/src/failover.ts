import { AppError } from "@getlayers/shared";
import { selectServer } from "./algorithms/index";
import type {
  FailoverDecisionRecord,
  FailoverResult,
  LoadBalancerServer,
  SelectionContext,
} from "./types";

export interface FailoverInput<T> {
  servers: LoadBalancerServer[];
  context: SelectionContext;
  attempt: (server: LoadBalancerServer, attemptNumber: number) => Promise<T>;
  maxRetries?: number;
  onServerFailure?: (server: LoadBalancerServer, error: unknown) => Promise<void> | void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 200) : "Attempt failed.";
}

/**
 * Selects a server and retries on the next best eligible server when an
 * attempt fails (max 2 retries by default). Every decision is emitted as a
 * record suitable for persistence in `load_balancing_decisions`.
 */
export async function executeWithFailover<T>(input: FailoverInput<T>): Promise<FailoverResult<T>> {
  const maxRetries = Math.max(0, Math.min(input.maxRetries ?? 2, 5));
  const decisions: FailoverDecisionRecord[] = [];
  const failed = new Set<string>();
  let attempt = 0;
  let lastError: unknown = null;
  while (attempt <= maxRetries) {
    attempt += 1;
    const remaining = input.servers.filter((server) => !failed.has(server.id));
    let selection;
    try {
      selection = selectServer(remaining, { ...input.context, previousServerId: attempt > 1 ? null : (input.context.previousServerId ?? null) });
    } catch (error) {
      if (error instanceof AppError && error.code === "CAPACITY_EXHAUSTED") {
        decisions.push({
          attempt,
          algorithm: input.context.algorithm,
          candidateServerIds: remaining.map((s) => s.id),
          selectedServerId: null,
          status: "capacity_exhausted",
          scores: {},
          reason: attempt === 1 ? "no_eligible_server" : "no_failover_candidate",
        });
        if (lastError) throw lastError;
        throw new AppError(
          "CAPACITY_EXHAUSTED",
          attempt === 1 ? error.message : "All eligible deployment servers failed during failover.",
          503,
          { code: "CAPACITY_EXHAUSTED", decisions },
        );
      }
      throw error;
    }
    const scoreMap: Record<string, number> = {};
    for (const score of selection.scores) scoreMap[score.serverId] = score.score;
    const record: FailoverDecisionRecord = {
      attempt,
      algorithm: selection.algorithm,
      candidateServerIds: selection.candidates.map((s) => s.id),
      selectedServerId: selection.server.id,
      status: attempt === 1 ? "selected" : "failover",
      scores: scoreMap,
      reason: attempt === 1 ? selection.reason : "failover",
    };
    decisions.push(record);
    try {
      const result = await input.attempt(selection.server, attempt);
      if (attempt > 1) decisions[decisions.length - 1] = { ...record, status: "failover", reason: "failover" };
      return { result, server: selection.server, decisions, attempts: attempt };
    } catch (error) {
      lastError = error;
      failed.add(selection.server.id);
      record.status = "failed";
      record.error = errorMessage(error);
      record.reason = attempt === 1 ? "attempt_failed" : "failover_attempt_failed";
      await input.onServerFailure?.(selection.server, error);
    }
  }
  if (lastError instanceof AppError) {
    const details = lastError.details && typeof lastError.details === "object" ? (lastError.details as Record<string, unknown>) : {};
    throw new AppError(lastError.code, lastError.message, lastError.status, { ...details, failoverDecisions: decisions });
  }
  const message = lastError instanceof Error ? lastError.message : "All deployment server attempts failed.";
  throw new AppError("PROVIDER_ERROR", message, 502, { failoverDecisions: decisions });
}
