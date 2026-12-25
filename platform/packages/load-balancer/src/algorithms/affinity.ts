import type { LoadBalancerServer, ServerScore } from "../types";

/** FNV-1a hash for deterministic tenant/project affinity. */
export function affinityHash(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Sticky routing: prefer previous server that hosted the project if still
 * eligible, otherwise deterministically pick a weighted rendezvous winner.
 */
export function selectAffinityServer(
  servers: LoadBalancerServer[],
  input: { affinityKey?: string | null; previousServerId?: string | null },
): { server: LoadBalancerServer; scores: ServerScore[]; reason: string } {
  if (servers.length === 0) throw new Error("No servers supplied to affinity selection.");
  const previous = input.previousServerId ? servers.find((s) => s.id === input.previousServerId) : undefined;
  if (previous) {
    return {
      server: previous,
      scores: [{ serverId: previous.id, score: 1, reason: "affinity_sticky_previous", details: { weight: previous.weight } }],
      reason: "affinity_sticky_previous",
    };
  }
  const key = input.affinityKey ?? "anonymous";
  const totalWeight = servers.reduce((sum, s) => sum + Math.max(1, s.weight), 0);
  const mapped = ((affinityHash(key) % Math.max(1, totalWeight)) + totalWeight) % Math.max(1, totalWeight);
  let cursor = 0;
  let chosen = servers[0] as LoadBalancerServer;
  for (const server of [...servers].sort((a, b) => a.id.localeCompare(b.id))) {
    cursor += Math.max(1, server.weight);
    if (mapped < cursor) {
      chosen = server;
      break;
    }
  }
  const scores: ServerScore[] = servers
    .map((server) => ({
      serverId: server.id,
      score: server.id === chosen.id ? 1 : 0,
      reason: server.id === chosen.id ? "affinity_hash_selected" : "affinity_hash_candidate",
      details: { weight: server.weight, hashBucket: mapped },
    }))
    .sort((a, b) => b.score - a.score || a.serverId.localeCompare(b.serverId));
  return { server: chosen, scores, reason: "affinity_hash" };
}
