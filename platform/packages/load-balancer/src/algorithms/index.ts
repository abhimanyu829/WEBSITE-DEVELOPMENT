import { AppError } from "@getlayers/shared";
import { filterCapacityAvailable } from "../capacity-filter";
import { filterHealthyServers } from "../health-filter";
import { scoreLeastConnections } from "./least-connections";
import { scoreLeastLoad } from "./least-load";
import { compareTieBreak } from "./tie-break";
import { createWeightedRoundRobinState, selectWeightedRoundRobin } from "./weighted-round-robin";
import { selectAffinityServer } from "./affinity";
import { isLoadBalancingAlgorithm, type LoadBalancerServer, type LoadBalancerState, type SelectionContext, type SelectionResult } from "../types";

export interface RankedCandidates {
  algorithm: SelectionContext["algorithm"];
  all: LoadBalancerServer[];
  eligible: LoadBalancerServer[];
  ranked: Array<{ server: LoadBalancerServer; score: number; reason: string }>;
  selected: LoadBalancerServer | null;
  reason: string;
}

/**
 * Unified selection path:
 * 1. filter healthy / non-maintenance / non-draining
 * 2. filter capacity available (never overflow a full server)
 * 3. rank with the requested explicit algorithm
 * 4. return CAPACITY_EXHAUSTED when no eligible server remains
 */
export function selectServer(servers: LoadBalancerServer[], context: SelectionContext): SelectionResult {
  if (!isLoadBalancingAlgorithm(context.algorithm)) throw new AppError("VALIDATION_ERROR", `Unknown load balancing algorithm "${String(context.algorithm)}".`, 400);
  const poolKey = context.poolKey;
  const scoped = poolKey ? servers.filter((s) => !poolKey || s.poolKey === poolKey) : servers;
  const healthy = filterHealthyServers(scoped);
  const eligible = filterCapacityAvailable(healthy);
  if (eligible.length === 0) {
    throw new AppError(
      "CAPACITY_EXHAUSTED",
      healthy.length === 0 ? "No healthy deployment server is available." : "All eligible deployment servers are at capacity.",
      503,
      { code: "CAPACITY_EXHAUSTED", algorithm: context.algorithm, total: scoped.length, healthy: healthy.length, eligible: 0 },
    );
  }
  const state: LoadBalancerState = context.state ?? { weightedRoundRobin: new Map(), affinity: new Map() };
  if (context.algorithm === "weighted_round_robin") {
    const key = `${poolKey ?? "all"}`;
    let rrState: { currentWeights: Map<string, number> };
    if (typeof context.sequenceIndex === "number" && context.sequenceIndex > 0) {
      rrState = createWeightedRoundRobinState();
      for (let i = 0; i < context.sequenceIndex; i += 1) selectWeightedRoundRobin(eligible, rrState);
    } else {
      const current = state.weightedRoundRobin.get(key) ?? new Map<string, number>();
      state.weightedRoundRobin.set(key, current);
      rrState = { currentWeights: current };
    }
    const rr = selectWeightedRoundRobin(eligible, rrState);
    const current = state.weightedRoundRobin.get(key) ?? new Map<string, number>();
    for (const [serverId, value] of rrState.currentWeights.entries()) current.set(serverId, value);
    state.weightedRoundRobin.set(key, current);
    return {
      server: rr.server,
      candidates: eligible,
      scores: rr.scores,
      algorithm: context.algorithm,
      reason: "weighted_round_robin",
    };
  }
  if (context.algorithm === "affinity") {
    const aff = selectAffinityServer(eligible, { affinityKey: context.affinityKey ?? null, previousServerId: context.previousServerId ?? null });
    if (context.affinityKey) state.affinity.set(context.affinityKey, aff.server.id);
    return {
      server: aff.server,
      candidates: eligible,
      scores: aff.scores,
      algorithm: context.algorithm,
      reason: aff.reason,
    };
  }
  const scores = context.algorithm === "least_load" ? scoreLeastLoad(eligible) : scoreLeastConnections(eligible);
  const top = scores[0];
  if (!top) throw new AppError("CAPACITY_EXHAUSTED", "All eligible deployment servers are at capacity.", 503, { code: "CAPACITY_EXHAUSTED" });
  const server = eligible.find((s) => s.id === top.serverId) as LoadBalancerServer;
  return {
    server,
    candidates: eligible,
    scores,
    algorithm: context.algorithm,
    reason: context.algorithm,
  };
}

export function rankCandidates(servers: LoadBalancerServer[], context: SelectionContext): RankedCandidates {
  try {
    const result = selectServer(servers, context);
    const ranked = result.scores.map((score) => ({
      server: result.candidates.find((s) => s.id === score.serverId) ?? result.server,
      score: score.score,
      reason: score.reason,
    }));
    if (ranked.length === 0 || ranked[0]?.server.id !== result.server.id) {
      ranked.unshift({ server: result.server, score: 1, reason: result.reason });
    }
    return { algorithm: context.algorithm, all: servers, eligible: result.candidates, ranked, selected: result.server, reason: result.reason };
  } catch (error) {
    if (error instanceof AppError && error.code === "CAPACITY_EXHAUSTED") {
      return { algorithm: context.algorithm, all: servers, eligible: [], ranked: [], selected: null, reason: "capacity_exhausted" };
    }
    throw error;
  }
}

export { createWeightedRoundRobinState, compareTieBreak, scoreLeastLoad, scoreLeastConnections };
