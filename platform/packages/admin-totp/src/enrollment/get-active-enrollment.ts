import { getStore, type BaseStore } from "@getlayers/db";
import type { AdminTotpEnrollmentRow } from "../types";

export interface EnrollmentQueryOptions {
  store?: BaseStore;
}

export async function getActiveEnrollment(
  email?: string | null,
  opts: EnrollmentQueryOptions = {},
): Promise<AdminTotpEnrollmentRow | null> {
  const store = opts.store ?? getStore();
  const filter: Record<string, unknown> = { is_active: true, revoked_at: null };
  if (email) filter.email = email.trim().toLowerCase();
  return store.getOne<AdminTotpEnrollmentRow>("admin_totp_enrollments", filter);
}

export async function getEnrollmentById(id: string, opts: EnrollmentQueryOptions = {}): Promise<AdminTotpEnrollmentRow | null> {
  const store = opts.store ?? getStore();
  return store.getOne<AdminTotpEnrollmentRow>("admin_totp_enrollments", { id });
}

export async function listEnrollments(email?: string, opts: EnrollmentQueryOptions = {}): Promise<AdminTotpEnrollmentRow[]> {
  const store = opts.store ?? getStore();
  const filter: Record<string, unknown> = {};
  if (email) filter.email = email.trim().toLowerCase();
  return store.list<AdminTotpEnrollmentRow>("admin_totp_enrollments", filter, { orderBy: "created_at", ascending: false });
}
