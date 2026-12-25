import type { LoadBalancerServer, ServerScore } from "../types";
import { compareTieBreak } from "./tie-break";

/** Lower average CPU+memory load wins. Tie-break: higher weight, then stable id order. */
export function scoreLeastLoad(servers: LoadBalancerServer[]): ServerScore[] {
  return servers
    .map((server) => {
      const avg = (server.cpuPercent + server.memoryPercent) / 2;
      return {
        serverId: server.id,
        score: Math.round((100 - avg) * 100) / 100,
        reason: `avg_load=${avg.toFixed(2)}`,
        details: { cpuPercent: server.cpuPercent, memoryPercent: server.memoryPercent, weight: server.weight },
      };
    })
    .sort((a, b) => b.score - a.score || compareTieBreak(servers, a.serverId, b.serverId));
}
