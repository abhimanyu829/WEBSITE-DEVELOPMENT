import { readEnv, readEnvNumber } from "@getlayers/shared/env";
import { TotpError } from "./errors";

export interface AdminTotpConfig {
  encryptionKey: Buffer;
  keyId: string;
  issuer: string;
  window: number;
  period: number;
  digits: number;
  slidingMinutes: number;
  absoluteMinutes: number;
  maxAttemptsPer5MinIp: number;
  maxAttemptsPerHourEmail: number;
  maxTotalLockout: number;
  lockoutMinutes: number;
  recoveryMaxAttemptsPerHourIp: number;
}

export function parseEncryptionKey(raw: string | undefined): Buffer {
  if (!raw) {
    throw new TotpError("CONFIG_ERROR", "TOTP encryption is not configured.");
  }
  const trimmed = raw.trim();
  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    key = Buffer.from(trimmed, "hex");
  } else {
    key = Buffer.from(trimmed, "base64");
  }
  if (key.length !== 32) {
    throw new TotpError("CONFIG_ERROR", "TOTP encryption key must be 32 bytes (base64 or hex).");
  }
  return key;
}

export function getAdminTotpConfig(overrides: { encryptionKey?: Buffer; keyId?: string } = {}): AdminTotpConfig {
  const encryptionKey = overrides.encryptionKey ?? parseEncryptionKey(readEnv("ADMIN_TOTP_ENCRYPTION_KEY"));
  if (encryptionKey.length !== 32) {
    throw new TotpError("CONFIG_ERROR", "TOTP encryption key must be 32 bytes.");
  }
  const clampInt = (value: number, min: number, max: number, fallback: number): number => {
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(value)));
  };
  const window = clampInt(readEnvNumber("ADMIN_TOTP_WINDOW", 1), 0, 2, 1);
  return {
    encryptionKey,
    keyId: overrides.keyId ?? readEnv("ADMIN_TOTP_ENCRYPTION_KEY_ID") ?? "v1",
    issuer: readEnv("ADMIN_TOTP_ISSUER") ?? "abhibhideveloper",
    window,
    period: clampInt(readEnvNumber("ADMIN_TOTP_PERIOD", 30), 15, 120, 30),
    digits: clampInt(readEnvNumber("ADMIN_TOTP_DIGITS", 6), 6, 8, 6),
    slidingMinutes: clampInt(readEnvNumber("ADMIN_TOTP_SESSION_SLIDING_MINUTES", 30), 1, 240, 30),
    absoluteMinutes: clampInt(readEnvNumber("ADMIN_TOTP_SESSION_ABSOLUTE_MINUTES", 120), 1, 1440, 120),
    maxAttemptsPer5MinIp: clampInt(readEnvNumber("ADMIN_TOTP_MAX_ATTEMPTS_PER_5MIN_IP", 5), 1, 1000, 5),
    maxAttemptsPerHourEmail: clampInt(readEnvNumber("ADMIN_TOTP_MAX_ATTEMPTS_PER_HOUR_EMAIL", 10), 1, 1000, 10),
    maxTotalLockout: clampInt(readEnvNumber("ADMIN_TOTP_MAX_TOTAL_ATTEMPTS_LOCKOUT", 20), 1, 10000, 20),
    lockoutMinutes: clampInt(readEnvNumber("ADMIN_TOTP_LOCKOUT_MINUTES", 30), 1, 1440, 30),
    recoveryMaxAttemptsPerHourIp: 3,
  };
}

/** Presence-only status for admin UI: never returns the key value. */
export function getAdminTotpConfigPresence(): { encryptionKeyConfigured: boolean; issuer: string } {
  const raw = readEnv("ADMIN_TOTP_ENCRYPTION_KEY");
  let encryptionKeyConfigured = false;
  try {
    parseEncryptionKey(raw);
    encryptionKeyConfigured = true;
  } catch {
    encryptionKeyConfigured = false;
  }
  return { encryptionKeyConfigured, issuer: readEnv("ADMIN_TOTP_ISSUER") ?? "abhibhideveloper" };
}
