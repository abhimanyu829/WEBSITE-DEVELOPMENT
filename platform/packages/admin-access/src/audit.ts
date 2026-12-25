import { isIP } from "node:net";
import { getStore, type BaseStore } from "@getlayers/db";
import { normalizeAdminEmail } from "./allowlist";

export type AdminAccessOutcome = "granted" | "not_allowlisted" | "unauthenticated" | "middleware_denied";

export interface AdminAccessAttemptInput {
  userId?: string | null;
  email?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  path?: string;
  method?: string | null;
  outcome: AdminAccessOutcome;
  request?: Request | null;
  store?: BaseStore;
}

export interface AdminAccessAttemptRow {
  id?: string | number;
  user_id: string | null;
  email: string | null;
  ip: string | null;
  user_agent: string | null;
  path: string;
  method: string | null;
  outcome: AdminAccessOutcome;
  created_at?: string;
}

function header(request: Request | null | undefined, name: string): string | null {
  if (!request) return null;
  try {
    const value = request.headers.get(name);
    return value === null || value.trim() === "" ? null : value;
  } catch {
    return null;
  }
}

function normalizeIp(raw: string | null): string | null {
  if (!raw) return null;
  const candidate = raw.trim().replace(/^"|"$/g, "");
  if (!candidate) return null;
  // Accept only strict IP literals; strip IPv6 zone/brackets and reject garbage.
  const bare = candidate.startsWith("[") && candidate.includes("]") ? candidate.slice(1, candidate.indexOf("]")) : candidate;
  const withoutZone = bare.split("%")[0] ?? bare;
  if (isIP(withoutZone) === 0) return null;
  return withoutZone.slice(0, 64);
}

function requestIp(request: Request | null | undefined): string | null {
  const direct = normalizeIp(header(request, "x-real-ip")) ?? normalizeIp(header(request, "cf-connecting-ip"));
  if (direct) return direct;
  const forwarded = header(request, "x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((part) => normalizeIp(part));
    const firstValid = parts.find((part): part is string => part !== null);
    if (firstValid) return firstValid;
  }
  return null;
}

/**
 * Records every admin access attempt (including denied and unauthenticated
 * attempts). Best-effort: an audit write failure must never turn a 404 denial
 * into a 500 that reveals the admin surface exists.
 */
export async function logAdminAccessAttempt(input: AdminAccessAttemptInput): Promise<{ logged: boolean }> {
  const path = input.path ?? header(input.request, "x-request-path") ?? "/admin";
  const method = input.method ?? header(input.request, "x-request-method") ?? header(input.request, "x-forwarded-method") ?? "GET";
  const ip = input.ip ?? requestIp(input.request);
  const userAgent = input.userAgent ?? header(input.request, "user-agent");
  const normalizedEmail = input.email ? normalizeAdminEmail(input.email) : null;
  const row: AdminAccessAttemptRow = {
    user_id: input.userId ?? null,
    email: normalizedEmail || null,
    ip: ip ?? null,
    user_agent: userAgent ?? null,
    path,
    method: method ? method.toUpperCase() : null,
    outcome: input.outcome,
  };
  try {
    const store = input.store ?? getStore();
    await store.insertRow("admin_access_attempts", row as unknown as Record<string, unknown>);
    return { logged: true };
  } catch {
    return { logged: false };
  }
}

export async function listAdminAccessAttempts(input: {
  limit?: number;
  outcome?: AdminAccessOutcome | null;
  email?: string | null;
  ip?: string | null;
  store?: BaseStore;
} = {}): Promise<AdminAccessAttemptRow[]> {
  const store = input.store ?? getStore();
  const filter: Record<string, unknown> = {};
  if (input.outcome) filter.outcome = input.outcome;
  if (input.email) filter.email = normalizeAdminEmail(input.email);
  if (input.ip) filter.ip = input.ip;
  return store.list<AdminAccessAttemptRow>("admin_access_attempts", filter, {
    orderBy: "created_at",
    ascending: false,
    limit: Math.min(Math.max(input.limit ?? 200, 1), 500),
  });
}
