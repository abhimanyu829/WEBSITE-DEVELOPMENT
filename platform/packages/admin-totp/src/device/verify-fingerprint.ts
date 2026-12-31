import { timingSafeEqual } from "node:crypto";

const SHA256_HEX = /^[0-9a-f]{64}$/i;

export function isValidFingerprint(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

/** Timing-safe comparison of two SHA-256 hex device fingerprints. */
export function verifyFingerprint(provided: string, stored: string): boolean {
  if (!isValidFingerprint(provided) || !isValidFingerprint(stored)) return false;
  try {
    return timingSafeEqual(Buffer.from(provided.toLowerCase(), "hex"), Buffer.from(stored.toLowerCase(), "hex"));
  } catch {
    return false;
  }
}

export function normalizeFingerprint(value: string): string {
  return value.trim().toLowerCase();
}
