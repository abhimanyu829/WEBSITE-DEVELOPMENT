import type { BaseStore } from "@getlayers/db";
import type { ConsumeRecoveryCodeResult } from "./consume-recovery-code";
import { consumeRecoveryCode } from "./consume-recovery-code";

export interface ReRegisterDeviceInput {
  email: string;
  recoveryCode: string;
  newDeviceFingerprint: string;
  userAgent?: string | null;
  ip?: string | null;
  store?: BaseStore;
  now?: Date;
}

/** Deliberate, audited device re-binding via a one-time recovery code (replaces old device). */
export async function reRegisterDevice(input: ReRegisterDeviceInput): Promise<ConsumeRecoveryCodeResult> {
  return consumeRecoveryCode({
    email: input.email,
    code: input.recoveryCode,
    newDeviceFingerprint: input.newDeviceFingerprint,
    ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
    ...(input.ip !== undefined ? { ip: input.ip } : {}),
    ...(input.store ? { store: input.store } : {}),
    ...(input.now ? { now: input.now } : {}),
  });
}
