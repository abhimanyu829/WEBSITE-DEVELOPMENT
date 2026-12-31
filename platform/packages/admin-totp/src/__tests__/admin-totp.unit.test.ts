import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LocalStore } from "@getlayers/db";
import {
  ADMIN_TOTP_COOKIE_NAME,
  checkRateLimit,
  computeDeviceFingerprint,
  createSession,
  decryptSecret,
  encryptSecret,
  enrollmentAad,
  formatRecoveryCode,
  generateCodeForSecret,
  generateRecoveryCodes,
  generateSecret,
  getAdminTotpConfig,
  getAdminTotpConfigPresence,
  hashRecoveryCode,
  hashSessionToken,
  isCodeReplayed,
  isValidFingerprint,
  lockoutKey,
  normalizeRecoveryCode,
  parseEncryptionKey,
  rateLimitKey,
  recordAttempt,
  resetRateLimitRedisClient,
  revokeSession,
  setRateLimitRedisClient,
  totpSessionCookieOptions,
  validateSession,
  verifyCode,
  verifyFingerprint,
  verifyRecoveryCode,
  TotpError,
  type RateLimitRedisClient,
} from "../index";
import type { AdminTotpSessionRow } from "../types";

const ENCRYPTION_KEY_B64 = Buffer.alloc(32, 7).toString("base64");
const originalEnv = new Map<string, string | undefined>();
let tempDir = "";
let store: LocalStore;

function setEnv(key: string, value: string | undefined): void {
  if (!originalEnv.has(key)) originalEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-admin-totp-unit-"));
  setEnv("ADMIN_TOTP_ENCRYPTION_KEY", ENCRYPTION_KEY_B64);
  setEnv("ADMIN_TOTP_WINDOW", "1");
  setEnv("ADMIN_TOTP_PERIOD", "30");
  setEnv("ADMIN_TOTP_DIGITS", "6");
});

beforeEach(() => {
  store = new LocalStore(join(tempDir, `store-${Math.random().toString(36).slice(2)}.json`));
});

afterEach(() => {
  // restore any test-local overrides except the base ones
  setEnv("ADMIN_TOTP_MAX_ATTEMPTS_PER_5MIN_IP", undefined);
  setEnv("ADMIN_TOTP_MAX_ATTEMPTS_PER_HOUR_EMAIL", undefined);
  setEnv("ADMIN_TOTP_MAX_TOTAL_ATTEMPTS_LOCKOUT", undefined);
});

afterAll(() => {
  for (const [key, value] of originalEnv.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("TOTP secret + QR generation", () => {
  it("generates a valid base32 secret, otpauth URI and PNG QR data URL", async () => {
    const generated = await generateSecret("admin@example.com");
    expect(generated.secret).toMatch(/^[A-Z2-7]+=*$/);
    expect(generated.secret.length).toBeGreaterThanOrEqual(32);
    expect(generated.uri).toContain("otpauth://totp/");
    expect(generated.uri).toContain("admin%40example.com");
    expect(generated.uri).toContain(`secret=${generated.secret}`);
    expect(generated.qrDataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(generated.qrDataUrl.length).toBeGreaterThan(200);
  });
});

describe("TOTP code verification windows", () => {
  const base = 1_800_000_000_000; // aligned to a 30s step

  it("accepts the current window code", async () => {
    const { secret } = await generateSecret("admin@example.com");
    const code = generateCodeForSecret(secret, { epoch: base });
    expect(verifyCode(secret, code, { epoch: base, window: 1 })).toBe(true);
  });

  it("accepts previous and next window codes", async () => {
    const { secret } = await generateSecret("admin@example.com");
    const previous = generateCodeForSecret(secret, { epoch: base - 30_000 });
    const next = generateCodeForSecret(secret, { epoch: base + 30_000 });
    expect(verifyCode(secret, previous, { epoch: base, window: 1 })).toBe(true);
    expect(verifyCode(secret, next, { epoch: base, window: 1 })).toBe(true);
  });

  it("rejects codes two windows old", async () => {
    const { secret } = await generateSecret("admin@example.com");
    const old = generateCodeForSecret(secret, { epoch: base - 60_000 });
    const future = generateCodeForSecret(secret, { epoch: base + 60_000 });
    expect(verifyCode(secret, old, { epoch: base, window: 1 })).toBe(false);
    expect(verifyCode(secret, future, { epoch: base, window: 1 })).toBe(false);
  });

  it("rejects invalid formats with INVALID_FORMAT", async () => {
    const { secret } = await generateSecret("admin@example.com");
    for (const bad of ["12345", "1234567", "abcdef", ""]) {
      expect(() => verifyCode(secret, bad)).toThrowError(TotpError);
      try {
        verifyCode(secret, bad);
      } catch (error) {
        expect((error as TotpError).code).toBe("INVALID_FORMAT");
      }
    }
  });
});

describe("replay prevention", () => {
  it("returns false for a fresh code and records it, then true for a duplicate", async () => {
    const now = new Date();
    expect(await isCodeReplayed("enr-1", "123456", { store, now })).toBe(false);
    expect(await isCodeReplayed("enr-1", "123456", { store, now })).toBe(true);
  });

  it("allows a different code and re-allows the first after the 90s TTL", async () => {
    const now = new Date("2030-01-01T00:00:00.000Z");
    expect(await isCodeReplayed("enr-1", "123456", { store, now })).toBe(false);
    expect(await isCodeReplayed("enr-1", "654321", { store, now })).toBe(false);
    expect(await isCodeReplayed("enr-1", "123456", { store, now: new Date(now.getTime() + 91_000) })).toBe(false);
  });
});

describe("device fingerprint + verification", () => {
  it("computeDeviceFingerprint returns 64 lowercase hex chars", async () => {
    const fingerprint = await computeDeviceFingerprint();
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(isValidFingerprint(fingerprint)).toBe(true);
  });

  it("verifyFingerprint accepts matching fingerprints and rejects mismatch/invalid values", () => {
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    expect(verifyFingerprint(a, a)).toBe(true);
    expect(verifyFingerprint(a.toUpperCase(), a)).toBe(true);
    expect(verifyFingerprint(a, b)).toBe(false);
    expect(verifyFingerprint("not-hex", a)).toBe(false);
    expect(verifyFingerprint(a, "short")).toBe(false);
  });
});

describe("AES-256-GCM secret encryption", () => {
  it("round-trips and uses a fresh nonce plus AAD binding", async () => {
    const { secret } = await generateSecret("admin@example.com");
    const aad = enrollmentAad("Admin@Example.com", "enr-1");
    const first = encryptSecret(secret, aad);
    const second = encryptSecret(secret, aad);
    expect(first.ciphertext).not.toContain(secret);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.nonce).not.toBe(second.nonce);
    expect(first.algorithm).toBe("aes-256-gcm");
    expect(decryptSecret(first, aad)).toBe(secret);
    expect(decryptSecret(second, aad)).toBe(secret);
  });

  it("fails to decrypt with wrong AAD or tampered ciphertext", async () => {
    const { secret } = await generateSecret("admin@example.com");
    const encrypted = encryptSecret(secret, enrollmentAad("admin@example.com", "enr-1"));
    expect(() => decryptSecret(encrypted, enrollmentAad("other@example.com", "enr-1"))).toThrowError(TotpError);
    // flip one nibble of ciphertext
    const raw = encrypted.ciphertext.slice(2);
    const first = raw[0] === "0" ? "1" : "0";
    const tampered = { ...encrypted, ciphertext: `\\x${first}${raw.slice(1)}` };
    expect(() => decryptSecret(tampered, enrollmentAad("admin@example.com", "enr-1"))).toThrowError(TotpError);
  });
});

describe("recovery codes", () => {
  it("generates 10 unique, correctly formatted, non-ambiguous codes", () => {
    const codes = generateRecoveryCodes(10);
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[A-HJKMNP-TV-Z2-9]{4}-[A-HJKMNP-TV-Z2-9]{4}$/);
      expect(code.replace("-", "")).toBe(normalizeRecoveryCode(code));
      expect(formatRecoveryCode(code.replace("-", ""))).toBe(code);
      expect(formatRecoveryCode(code.toLowerCase())).toBe(code);
    }
  });

  it("hashes codes with a per-code salt and never stores the plaintext", () => {
    const [code] = generateRecoveryCodes(1);
    const first = hashRecoveryCode(code!);
    const second = hashRecoveryCode(code!);
    expect(first).not.toBe(second);
    expect(first).not.toContain(code!);
    expect(first).toMatch(/^[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(verifyRecoveryCode(code!, first)).toBe(true);
    expect(verifyRecoveryCode(code!.toLowerCase(), first)).toBe(true);
    expect(verifyRecoveryCode("AAAA-BBBB", first)).toBe(false);
    expect(verifyRecoveryCode(code!, "malformed")).toBe(false);
  });
});

describe("sessions", () => {
  it("stores only a hash of the session token and validates a valid token", async () => {
    const created = await createSession("enr-1", "Admin@Example.com", "a".repeat(64), "127.0.0.1", "vitest", { store });
    const rows = await store.list<AdminTotpSessionRow>("admin_totp_sessions", { id: created.session.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.session_token_hash).toBe(hashSessionToken(created.rawToken));
    expect(rows[0]!.session_token_hash).not.toBe(created.rawToken);
    expect(rows[0]!.email).toBe("admin@example.com");
    const session = await validateSession(created.rawToken, { store });
    expect(session?.id).toBe(created.session.id);
    expect(session?.email).toBe("admin@example.com");
  });

  it("returns null for wrong, expired, and revoked tokens", async () => {
    const created = await createSession("enr-1", "admin@example.com", "a".repeat(64), "127.0.0.1", null, { store });
    expect(await validateSession(`${created.rawToken}x`, { store })).toBeNull();
    expect(await validateSession(null, { store })).toBeNull();
    expect(await validateSession(created.rawToken, { store, now: new Date(Date.now() + 31 * 60_000) })).toBeNull();
    const created2 = await createSession("enr-1", "admin@example.com", "a".repeat(64), "127.0.0.1", null, { store });
    expect(await revokeSession(created2.session.id, "test", { store })).toBe(true);
    expect(await validateSession(created2.rawToken, { store })).toBeNull();
  });

  it("extends sliding expiry up to the absolute 2 hour cap", async () => {
    const t0 = new Date("2030-01-01T12:00:00.000Z");
    const created = await createSession("enr-1", "admin@example.com", "a".repeat(64), "127.0.0.1", null, { store, now: t0 });
    expect(created.expiresAt.getTime()).toBe(t0.getTime() + 30 * 60_000);
    expect(created.absoluteExpiresAt.getTime()).toBe(t0.getTime() + 120 * 60_000);

    const sliding = await validateSession(created.rawToken, { store, now: new Date(t0.getTime() + 20 * 60_000) });
    expect(sliding).not.toBeNull();
    expect(sliding!.expiresAt.getTime()).toBe(t0.getTime() + 50 * 60_000);

    // Keep touching within the sliding window; expiry must never exceed the 2h absolute cap.
    for (const minutes of [40, 60, 80, 100, 119]) {
      const touched = await validateSession(created.rawToken, { store, now: new Date(t0.getTime() + minutes * 60_000) });
      expect(touched).not.toBeNull();
      expect(touched!.expiresAt.getTime()).toBeLessThanOrEqual(t0.getTime() + 120 * 60_000);
    }
    const capped = await validateSession(created.rawToken, { store, now: new Date(t0.getTime() + 119 * 60_000) });
    expect(capped!.expiresAt.getTime()).toBe(t0.getTime() + 120 * 60_000);
    expect(await validateSession(created.rawToken, { store, now: new Date(t0.getTime() + 121 * 60_000) })).toBeNull();
  });

  it("builds secure HttpOnly SameSite=Strict cookie options", () => {
    const expires = new Date(Date.now() + 60_000);
    setEnv("NODE_ENV", "production");
    const prod = totpSessionCookieOptions(expires);
    expect(ADMIN_TOTP_COOKIE_NAME).toBe("__admin_totp_session");
    expect(prod.httpOnly).toBe(true);
    expect(prod.sameSite).toBe("strict");
    expect(prod.secure).toBe(true);
    expect(prod.path).toBe("/");
    expect(prod.maxAge).toBeGreaterThan(0);
    setEnv("NODE_ENV", "test");
    expect(totpSessionCookieOptions(expires).secure).toBe(false);
  });
});

function createMemoryRedis(): RateLimitRedisClient {
  const data = new Map<string, { value: string; expiresAt: number }>();
  const getEntry = (key: string) => {
    const entry = data.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      data.delete(key);
      return null;
    }
    return entry;
  };
  return {
    async get(key) {
      return getEntry(key)?.value ?? null;
    },
    async set(key, value, _mode, ttlMs) {
      data.set(key, { value, expiresAt: Date.now() + ttlMs });
      return "OK";
    },
    async del(key) {
      data.delete(key);
      return 1;
    },
    async incr(key) {
      const entry = getEntry(key);
      const next = entry ? Number(entry.value) + 1 : 1;
      data.set(key, { value: String(next), expiresAt: entry?.expiresAt ?? Date.now() + 60_000 });
      return next;
    },
    async pexpire(key, ttlMs) {
      const entry = getEntry(key);
      if (entry) entry.expiresAt = Date.now() + ttlMs;
      return 1;
    },
    async pttl(key) {
      const entry = getEntry(key);
      return entry ? Math.max(0, entry.expiresAt - Date.now()) : -2;
    },
  };
}

describe("config parsing and key validation", () => {
  it("parses valid 32-byte base64 key", () => {
    const key = parseEncryptionKey(Buffer.alloc(32, 3).toString("base64"));
    expect(key.length).toBe(32);
  });

  it("parses valid 64-char hex key", () => {
    const hex = "ab".repeat(32);
    const key = parseEncryptionKey(hex);
    expect(key.length).toBe(32);
    expect(key.toString("hex")).toBe(hex);
  });

  it("trims whitespace around encryption keys", () => {
    const key = parseEncryptionKey(`  ${Buffer.alloc(32, 4).toString("base64")}  `);
    expect(key.length).toBe(32);
  });

  it("rejects missing encryption key with CONFIG_ERROR", () => {
    expect(() => parseEncryptionKey(undefined)).toThrowError(TotpError);
    expect(() => parseEncryptionKey("")).toThrowError(TotpError);
  });

  it("rejects short encryption key with CONFIG_ERROR", () => {
    expect(() => parseEncryptionKey(Buffer.alloc(16, 1).toString("base64"))).toThrowError(TotpError);
  });

  it("rejects oversized encryption key with CONFIG_ERROR", () => {
    expect(() => parseEncryptionKey(Buffer.alloc(64, 1).toString("base64"))).toThrowError(TotpError);
  });

  it("clamps window/period/digits config values to safe bounds", () => {
    setEnv("ADMIN_TOTP_WINDOW", "99");
    setEnv("ADMIN_TOTP_PERIOD", "1");
    setEnv("ADMIN_TOTP_DIGITS", "12");
    const cfg = getAdminTotpConfig();
    expect(cfg.window).toBe(2);
    expect(cfg.period).toBe(15);
    expect(cfg.digits).toBe(8);
    setEnv("ADMIN_TOTP_WINDOW", "1");
    setEnv("ADMIN_TOTP_PERIOD", "30");
    setEnv("ADMIN_TOTP_DIGITS", "6");
  });

  it("getAdminTotpConfig accepts explicit encryptionKey override", () => {
    const override = Buffer.alloc(32, 11);
    const cfg = getAdminTotpConfig({ encryptionKey: override, keyId: "v2" });
    expect(cfg.encryptionKey.equals(override)).toBe(true);
    expect(cfg.keyId).toBe("v2");
  });

  it("getAdminTotpConfigPresence reports true without leaking key material", () => {
    const presence = getAdminTotpConfigPresence();
    expect(presence.encryptionKeyConfigured).toBe(true);
    expect(JSON.stringify(presence)).not.toContain(ENCRYPTION_KEY_B64);
  });

  it("getAdminTotpConfigPresence returns false when key is invalid", () => {
    setEnv("ADMIN_TOTP_ENCRYPTION_KEY", "not-a-valid-key");
    expect(getAdminTotpConfigPresence().encryptionKeyConfigured).toBe(false);
    setEnv("ADMIN_TOTP_ENCRYPTION_KEY", ENCRYPTION_KEY_B64);
  });
});

describe("crypto, fingerprint and recovery edge cases", () => {
  it("enrollmentAad normalizes email case consistently", () => {
    expect(enrollmentAad("Admin@Example.com", "enr-1")).toBe(enrollmentAad("admin@example.com", "enr-1"));
  });

  it("hashSessionToken is deterministic SHA-256 hex", () => {
    const h1 = hashSessionToken("token-abc");
    const h2 = hashSessionToken("token-abc");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).not.toBe(hashSessionToken("token-abd"));
  });

  it("isValidFingerprint rejects empty, short, long and non-hex strings", () => {
    expect(isValidFingerprint("")).toBe(false);
    expect(isValidFingerprint("a".repeat(63))).toBe(false);
    expect(isValidFingerprint("a".repeat(65))).toBe(false);
    expect(isValidFingerprint("g".repeat(64))).toBe(false);
    expect(isValidFingerprint("0123456789abcdef".repeat(4))).toBe(true);
  });

  it("normalizeRecoveryCode strips dashes, spaces and uppercases", () => {
    expect(normalizeRecoveryCode(" abcd - efgh ")).toBe("ABCDEFGH");
  });

  it("formatRecoveryCode formats 8-char normalized codes with hyphen", () => {
    expect(formatRecoveryCode("abcd2345")).toBe("ABCD-2345");
  });

  it("generateRecoveryCodes respects custom count", () => {
    const codes = generateRecoveryCodes(4);
    expect(codes).toHaveLength(4);
    expect(new Set(codes).size).toBe(4);
  });

  it("verifyCode rejects whitespace-padded codes and empty secret with INVALID_FORMAT", async () => {
    const { secret } = await generateSecret("admin@example.com");
    const code = generateCodeForSecret(secret);
    expect(() => verifyCode(secret, ` ${code} `)).toThrowError(TotpError);
    expect(() => verifyCode("", code)).toThrowError(TotpError);
  });

  it("TotpError carries code, status and optional retryAfterSeconds", () => {
    const err = new TotpError("RATE_LIMITED", "Too many attempts", { retryAfterSeconds: 42 });
    expect(err.code).toBe("RATE_LIMITED");
    expect(err.status).toBe(429);
    expect(err.retryAfterSeconds).toBe(42);
  });
});

describe("Redis + DB fallback rate limiter", () => {
  afterEach(() => {
    resetRateLimitRedisClient();
  });

  it("rateLimitKey and lockoutKey normalize casing", () => {
    expect(lockoutKey("ADMIN@EXAMPLE.COM")).toBe("lockout:email:admin@example.com");
    expect(rateLimitKey("verify", "email", "ADMIN@EXAMPLE.COM")).toBe("verify:email:admin@example.com");
  });

  it("blocks IP after 5 failed attempts using Redis backend", async () => {
    const redis = createMemoryRedis();
    setRateLimitRedisClient(redis);
    for (let i = 0; i < 5; i += 1) {
      await recordAttempt("verify", "admin@example.com", "203.0.113.77", false, { store, redis });
    }
    const check = await checkRateLimit("verify", "admin@example.com", "203.0.113.77", { store, redis });
    expect(check.allowed).toBe(false);
    expect(check.reason).toBe("ip_limit");
    expect(check.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("clears Redis verify counters on successful attempt", async () => {
    const redis = createMemoryRedis();
    for (let i = 0; i < 4; i += 1) {
      await recordAttempt("verify", "admin@example.com", "203.0.113.78", false, { store, redis });
    }
    await recordAttempt("verify", "admin@example.com", "203.0.113.78", true, { store, redis });
    const check = await checkRateLimit("verify", "admin@example.com", "203.0.113.78", { store, redis });
    expect(check.allowed).toBe(true);
  });

  it("enforces Redis recovery limit (3/hour/IP)", async () => {
    const redis = createMemoryRedis();
    for (let i = 0; i < 3; i += 1) {
      await recordAttempt("recovery", "admin@example.com", "203.0.113.79", false, { store, redis });
    }
    const check = await checkRateLimit("recovery", "admin@example.com", "203.0.113.79", { store, redis });
    expect(check.allowed).toBe(false);
    expect(check.reason).toBe("recovery_limit");
  });

  it("falls back seamlessly to DB when Redis throws", async () => {
    const failingRedis: RateLimitRedisClient = {
      async get() { throw new Error("redis down"); },
      async set() { throw new Error("redis down"); },
      async del() { throw new Error("redis down"); },
      async incr() { throw new Error("redis down"); },
      async pexpire() { throw new Error("redis down"); },
      async pttl() { throw new Error("redis down"); },
    };
    for (let i = 0; i < 5; i += 1) {
      await recordAttempt("verify", "admin@example.com", "203.0.113.80", false, { store, redis: failingRedis });
    }
    const check = await checkRateLimit("verify", "admin@example.com", "203.0.113.80", { store, redis: failingRedis });
    expect(check.allowed).toBe(false);
    expect(check.reason).toBe("ip_limit");
  });

  it("falls back cleanly to DB when Redis client is explicitly null", async () => {
    await recordAttempt("setup", "admin@example.com", null, false, { store, redis: null });
    await recordAttempt("setup", "admin@example.com", null, false, { store, redis: null });
    await recordAttempt("setup", "admin@example.com", null, false, { store, redis: null });
    const check = await checkRateLimit("setup", "admin@example.com", null, { store, redis: null });
    expect(check.allowed).toBe(false);
    expect(check.reason).toBe("email_limit");
  });
});
