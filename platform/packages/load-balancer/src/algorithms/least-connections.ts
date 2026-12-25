import type { LoadBalancerServer, ServerScore } from "../types";
import { compareTieBreak } from "./tie-break";

/** Fewest active deployments wins. Tie-break: weight then stable id order. */
export function scoreLeastConnections(servers: LoadBalancerServer[]): ServerScore[] {
  return servers
    .map((server) => ({
      serverId: server.id,
      score: -server.activeDeployments,
      reason: `active_deployments=${server.activeDeployments}`,
      details: { activeDeployments: server.activeDeployments, activeConnections: server.activeConnections, weight: server.weight },
    }))
    .sort((a, b) => b.score - a.score || compareTieBreak(servers, a.serverId, b.serverId));
}
