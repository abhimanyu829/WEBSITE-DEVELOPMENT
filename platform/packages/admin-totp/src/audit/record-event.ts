import { getStore, type BaseStore } from "@getlayers/db";
import type { AdminTotpEventRow, AdminTotpEventType } from "../types";

export interface RecordEventInput {
  enrollmentId?: string | null;
  email?: string | null;
  eventType: AdminTotpEventType;
  ipAddress?: string | null;
  userAgent?: string | null;
  deviceFingerprintHash?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export interface RecordEventOptions {
  store?: BaseStore;
  now?: Date;
}

/** Writes an audit event. Callers must never pass secrets, codes or session tokens. */
export async function recordEvent(input: RecordEventInput, opts: RecordEventOptions = {}): Promise<void> {
  try {
    const store = opts.store ?? getStore();
    const row: Record<string, unknown> = {
      enrollment_id: input.enrollmentId ?? null,
      email: input.email ?? null,
      event_type: input.eventType,
      ip_address: input.ipAddress ?? null,
      user_agent: input.userAgent ?? null,
      device_fingerprint_hash: input.deviceFingerprintHash ?? null,
      reason: input.reason ?? null,
      metadata: input.metadata ?? {},
      created_at: (opts.now ?? new Date()).toISOString(),
    };
    await store.insertRow("admin_totp_events", row);
  } catch {
    // Audit failures must never be converted into auth bypasses; they are
    // swallowed here and the caller's deny path still applies.
  }
}

export async function listAdminTotpEvents(
  filters: { eventType?: AdminTotpEventType; email?: string; limit?: number } = {},
  opts: { store?: BaseStore } = {},
): Promise<AdminTotpEventRow[]> {
  const store = opts.store ?? getStore();
  const filter: Record<string, unknown> = {};
  if (filters.eventType) filter.event_type = filters.eventType;
  if (filters.email) filter.email = filters.email.toLowerCase();
  const rows = await store.list<Record<string, unknown>>("admin_totp_events", filter, {
    orderBy: "created_at",
    ascending: false,
    limit: filters.limit ?? 200,
  });
  return rows.map((row) => ({
    ...(row.id !== undefined ? { id: row.id as string | number } : {}),
    enrollment_id: (row.enrollment_id as string | null | undefined) ?? null,
    email: (row.email as string | null | undefined) ?? null,
    event_type: row.event_type as AdminTotpEventType,
    ip_address: (row.ip_address as string | null | undefined) ?? null,
    user_agent: (row.user_agent as string | null | undefined) ?? null,
    device_fingerprint_hash: (row.device_fingerprint_hash as string | null | undefined) ?? null,
    reason: (row.reason as string | null | undefined) ?? null,
    metadata: (row.metadata as Record<string, unknown> | undefined) ?? {},
    ...(row.created_at !== undefined ? { created_at: row.created_at as string } : {}),
  }));
}
