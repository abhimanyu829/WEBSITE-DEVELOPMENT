import type { LoadBalancerServer } from "../types";

export function compareTieBreak(servers: LoadBalancerServer[], aId: string, bId: string): number {
  const a = servers.find((s) => s.id === aId);
  const b = servers.find((s) => s.id === bId);
  if (!a || !b) return 0;
  if (b.weight !== a.weight) return b.weight - a.weight;
  return a.id.localeCompare(b.id);
}