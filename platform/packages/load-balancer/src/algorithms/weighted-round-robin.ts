import type { LoadBalancerServer, ServerScore } from "../types";
import { compareTieBreak } from "./tie-break";

export interface WeightedRoundRobinState {
  currentWeights: Map<string, number>;
}

export function createWeightedRoundRobinState(): WeightedRoundRobinState {
  return { currentWeights: new Map() };
}

/**
 * Smooth weighted round-robin (Nginx algorithm). Returns the selected server and
 * exposes per-server effective weights as scores for auditability.
 */
export function selectWeightedRoundRobin(servers: LoadBalancerServer[], state: WeightedRoundRobinState): { server: LoadBalancerServer; scores: ServerScore[] } {
  if (servers.length === 0) throw new Error("No servers supplied to weighted round-robin.");
  const totalWeight = servers.reduce((sum, server) => sum + Math.max(1, server.weight), 0);
  let selected: LoadBalancerServer | null = null;
  let selectedCurrent = -Infinity;
  const nextWeights = new Map<string, number>();
  for (const server of servers) {
    const weight = Math.max(1, server.weight);
    const current = (state.currentWeights.get(server.id) ?? 0) + weight;
    nextWeights.set(server.id, current);
  }
  for (const server of servers) {
    const current = nextWeights.get(server.id) ?? 0;
    if (selected === null || current > selectedCurrent || (current === selectedCurrent && compareTieBreak(servers, server.id, selected.id) < 0)) {
      selected = server;
      selectedCurrent = current;
    }
  }
  for (const server of servers) {
    const current = nextWeights.get(server.id) ?? 0;
    state.currentWeights.set(server.id, server.id === selected?.id ? current - totalWeight : current);
  }
  const scores: ServerScore[] = servers
    .map((server) => ({
      serverId: server.id,
      score: Math.round(((nextWeights.get(server.id) ?? 0) / Math.max(1, totalWeight)) * 10000) / 10000,
      reason: `weight=${server.weight}`,
      details: { weight: server.weight, totalWeight, selected: server.id === selected?.id },
    }))
    .sort((a, b) => compareTieBreak(servers, a.serverId, b.serverId));
  return { server: selected as LoadBalancerServer, scores };
}
