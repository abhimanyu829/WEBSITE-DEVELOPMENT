import type { BaseStore } from "@getlayers/db";
import type { AdminTotpSession } from "../types";
import { validateSession } from "./validate-session";

export interface RefreshSessionOptions {
  store?: BaseStore;
  now?: Date;
}

/** Explicitly extends the sliding TTL (bounded by the absolute cap). Returns null if invalid/expired. */
export async function refreshSession(rawToken: string | null | undefined, opts: RefreshSessionOptions = {}): Promise<AdminTotpSession | null> {
  return validateSession(rawToken, { ...(opts.store ? { store: opts.store } : {}), ...(opts.now ? { now: opts.now } : {}), touch: true });
}
