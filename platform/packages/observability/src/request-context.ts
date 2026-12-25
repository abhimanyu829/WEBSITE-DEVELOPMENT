import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

export interface RequestContextStore {
  requestId: string;
  route?: string;
  task?: string;
  orgId?: string;
  userId?: string;
  projectId?: string;
  [key: string]: unknown;
}

/**
 * AsyncLocalStorage-backed correlation context. Every log line emitted while a
 * request/task is in scope automatically carries requestId, orgId and userId.
 */
export const requestContext = new AsyncLocalStorage<RequestContextStore>();

export function newRequestId(): string {
  return randomUUID();
}

export function withRequestContext<T>(fn: () => T, seed: Partial<RequestContextStore> = {}): T {
  const existing = requestContext.getStore();
  const store: RequestContextStore = {
    ...(existing ?? {}),
    ...seed,
    requestId: seed.requestId ?? existing?.requestId ?? newRequestId(),
  };
  return requestContext.run(store, fn);
}

export function enterRequestContext(seed: Partial<RequestContextStore> = {}): RequestContextStore {
  // Start a fresh store; never inherit identity fields from a prior request.
  const store: RequestContextStore = {
    requestId: seed.requestId ?? newRequestId(),
    ...seed,
  };
  requestContext.enterWith(store);
  return store;
}

export function getRequestContext(): RequestContextStore | undefined {
  return requestContext.getStore();
}

export function getRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}

export function updateRequestContext(patch: Partial<RequestContextStore>): void {
  const store = requestContext.getStore();
  if (store) Object.assign(store, patch);
}
