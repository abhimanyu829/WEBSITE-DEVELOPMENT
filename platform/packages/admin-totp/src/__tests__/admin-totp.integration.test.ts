import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LocalStore } from "@getlayers/db";
import {
  completeEnrollment,
  consumeRecoveryCode,
  createSession,
  getActiveEnrollment,
  getAdminTotpStatus,
  generateCodeForSecret,
  listAdminTotpEvents,
  startEnrollment,
  TotpError,
  validateSession,
  verifyTotpChallenge,
} from "../index";
import type { AdminTotpEnrollmentRow, AdminTotpSessionRow } from "../types";

const ENCRYPTION_KEY_B64 = Buffer.alloc(32, 9).toString("base64");
const EMAIL = "admin@example.com";
const FP_A = "a".repeat(64);
const FP_B = "b".repeat(64);
const originalEnv = new Map<string, string | undefined>();
let tempDir = "";
let storePath = "";
let store: LocalStore;

function setEnv(key: string, value: string | undefined): void {
  if (!originalEnv.has(key)) originalEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function freshStore(label: string): LocalStore {
  storePath = join(tempDir, `store-${label}-${Math.random().toString(36).slice(2)}.json`);
  store = new LocalStore(storePath);
  return store;
}

function wrongCode(secret: string): string {
  return generateCodeForSecret(secret, { epoch: Date.now() + 300_000 });
}

function freshFutureCode(secret: string): string {
  return generateCodeForSecret(secret, { epoch: Date.now() + 30_000 });
}

async function enroll(
  target: LocalStore,
  email = EMAIL,
  fingerprint = FP_A,
): Promise<{
  secret: string;
  enrollmentId: string;
  recoveryCodes: string[];
  rawToken: string;
  enrollment: AdminTotpEnrollmentRow;
}> {
  const started = await startEnrollment({ email, clerkUserId: "user_test", store: target });
  const code = generateCodeForSecret(started.secret);
  const completed = await completeEnrollment({
    enrollmentId: started.enrollmentId,
    email,
    code,
    deviceFingerprint: fingerprint,
    userAgent: "vitest-agent",
    ip: "198.51.100.1",
    store: target,
  });
  return {
    secret: started.secret,
    enrollmentId: started.enrollmentId,
    recoveryCodes: started.recoveryCodes,
    rawToken: completed.rawToken,
    enrollment: completed.enrollment,
  };
}

async function expectTotpError(promise: Promise<unknown>, code: string): Promise<TotpError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(TotpError);
    expect((error as TotpError).code).toBe(code);
    return error as TotpError;
  }
  throw new Error(`Expected TotpError(${code}) but promise resolved.`);
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-admin-totp-int-"));
  setEnv("ADMIN_TOTP_ENCRYPTION_KEY", ENCRYPTION_KEY_B64);
  setEnv("ADMIN_TOTP_WINDOW", "1");
  setEnv("ADMIN_TOTP_PERIOD", "30");
  setEnv("ADMIN_TOTP_DIGITS", "6");
  setEnv("ADMIN_TOTP_SESSION_SLIDING_MINUTES", "30");
  setEnv("ADMIN_TOTP_SESSION_ABSOLUTE_MINUTES", "120");
  setEnv("ADMIN_TOTP_LOCKOUT_MINUTES", "30");
});

beforeEach(() => {
  freshStore("test");
  setEnv("ADMIN_TOTP_MAX_ATTEMPTS_PER_5MIN_IP", undefined);
  setEnv("ADMIN_TOTP_MAX_ATTEMPTS_PER_HOUR_EMAIL", undefined);
  setEnv("ADMIN_TOTP_MAX_TOTAL_ATTEMPTS_LOCKOUT", undefined);
});

afterEach(() => {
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

describe("enrollment integration", () => {
  it("runs start -> complete -> verify success and enforces a single active enrollment", async () => {
    const started = await startEnrollment({ email: EMAIL, clerkUserId: "user_test", store });
    expect(started.secret).toMatch(/^[A-Z2-7]+=*$/);
    expect(started.recoveryCodes).toHaveLength(10);
    const pending = await store.list<AdminTotpEnrollmentRow>("admin_totp_enrollments", { id: started.enrollmentId });
    expect(pending[0]!.is_active).toBe(false);
    expect(pending[0]!.totp_secret_ciphertext).not.toContain(started.secret);
    expect(JSON.stringify(pending[0]!.recovery_codes_hashes)).not.toContain(started.recoveryCodes[0]!);

    const code = generateCodeForSecret(started.secret);
    const completed = await completeEnrollment({
      enrollmentId: started.enrollmentId,
      email: EMAIL,
      code,
      deviceFingerprint: FP_A,
      userAgent: "vitest-agent",
      ip: "198.51.100.1",
      store,
    });
    expect(completed.enrollment.is_active).toBe(true);
    expect(completed.enrollment.is_verified).toBe(true);
    expect(completed.enrollment.device_fingerprint_hash).toBe(FP_A);
    expect(completed.enrollment.recovery_codes_remaining).toBe(10);
    expect(await validateSession(completed.rawToken, { store })).not.toBeNull();

    const verified = await verifyTotpChallenge({
      email: EMAIL,
      code: freshFutureCode(started.secret),
      deviceFingerprint: FP_A,
      userAgent: "vitest-agent",
      ip: "198.51.100.1",
      store,
    });
    expect(verified.ok).toBe(true);
    expect(await validateSession(verified.rawToken, { store })).not.toBeNull();

    const active = await getActiveEnrollment(EMAIL, { store });
    expect(active?.id).toBe(started.enrollmentId);

    await expectTotpError(
      startEnrollment({ email: EMAIL, clerkUserId: "user_test", store }),
      "ALREADY_ENROLLED",
    );

    const events = await listAdminTotpEvents({ limit: 100 }, { store });
    const types = events.map((event) => event.event_type);
    expect(types).toContain("setup_started");
    expect(types).toContain("setup_completed");
    expect(types).toContain("verify_success");
    expect(types).toContain("session_created");
  });

  it("revokes a pending enrollment after 3 failed setup codes", async () => {
    const started = await startEnrollment({ email: EMAIL, clerkUserId: "user_test", store });
    for (let i = 0; i < 3; i += 1) {
      await expectTotpError(
        completeEnrollment({
          enrollmentId: started.enrollmentId,
          email: EMAIL,
          code: wrongCode(started.secret),
          deviceFingerprint: FP_A,
          store,
        }),
        "INVALID_CODE",
      );
    }
    const rows = await store.list<AdminTotpEnrollmentRow>("admin_totp_enrollments", { id: started.enrollmentId });
    expect(rows[0]!.revoked_at).not.toBeNull();
    expect(rows[0]!.revoked_reason).toBe("setup_failed_limit");
    const events = await listAdminTotpEvents({ limit: 100 }, { store });
    expect(events.filter((event) => event.event_type === "setup_failed").length).toBe(3);
    expect(events.some((event) => event.event_type === "enrollment_revoked")).toBe(true);
  });

  it("restarts pending enrollment without creating a second active enrollment", async () => {
    const first = await startEnrollment({ email: EMAIL, clerkUserId: "user_test", store });
    const second = await startEnrollment({ email: EMAIL, clerkUserId: "user_test", store });
    expect(second.enrollmentId).not.toBe(first.enrollmentId);
    const rows = await store.list<AdminTotpEnrollmentRow>("admin_totp_enrollments", {});
    expect(rows.filter((row) => row.is_active).length).toBe(0);
    expect(rows.find((row) => row.id === first.enrollmentId)?.revoked_reason).toBe("setup_restarted");
  });
});

describe("verification integration", () => {
  it("rejects a different device and generic-error codes while accepting the bound device", async () => {
    const { secret, rawToken } = await enroll(store);
    const currentFpA = await store.list<AdminTotpEnrollmentRow>("admin_totp_enrollments", { email: EMAIL });
    expect(currentFpA[0]!.device_fingerprint_hash).toBe(FP_A);

    const deviceError = await expectTotpError(
      verifyTotpChallenge({ email: EMAIL, code: freshFutureCode(secret), deviceFingerprint: FP_B, ip: "198.51.100.2", store }),
      "INVALID_DEVICE",
    );
    const badCode = await expectTotpError(
      verifyTotpChallenge({ email: EMAIL, code: wrongCode(secret), deviceFingerprint: FP_A, ip: "198.51.100.3", store }),
      "INVALID_CODE",
    );
    expect(deviceError.message).toBe(badCode.message);
    expect(deviceError.message).toBe("Verification failed. Please check your authenticator app and try again.");

    // The enrollment still allows the bound device with a fresh code.
    const success = await verifyTotpChallenge({
      email: EMAIL,
      code: freshFutureCode(secret),
      deviceFingerprint: FP_A,
      ip: "198.51.100.4",
      store,
    });
    expect(success.ok).toBe(true);
    expect(await validateSession(rawToken, { store })).not.toBeNull();

    const events = await listAdminTotpEvents({ limit: 100 }, { store });
    expect(events.some((event) => event.event_type === "verify_failed_device")).toBe(true);
    expect(events.some((event) => event.event_type === "verify_failed_code")).toBe(true);
    expect(events.some((event) => event.event_type === "verify_success")).toBe(true);
  });

  it("rejects a replayed code after one successful verification", async () => {
    const { secret } = await enroll(store);
    const code = freshFutureCode(secret);
    const first = await verifyTotpChallenge({ email: EMAIL, code, deviceFingerprint: FP_A, ip: "198.51.100.5", store });
    expect(first.ok).toBe(true);
    const replayError = await expectTotpError(
      verifyTotpChallenge({ email: EMAIL, code, deviceFingerprint: FP_A, ip: "198.51.100.6", store }),
      "CODE_REPLAYED",
    );
    expect(replayError.message).toBe("Verification failed. Please check your authenticator app and try again.");
    const events = await listAdminTotpEvents({ limit: 100 }, { store });
    expect(events.some((event) => event.event_type === "used_code_replay_blocked")).toBe(true);
    expect(events.some((event) => event.event_type === "verify_failed_replay")).toBe(true);
  });

  it("expires sessions after 30 minutes idle and caps them at 2 hours absolute", async () => {
    const t0 = new Date("2030-02-01T10:00:00.000Z");
    const created = await createSession("enr-1", EMAIL, FP_A, "198.51.100.7", "vitest", { store, now: t0 });
    expect(created.expiresAt.getTime()).toBe(t0.getTime() + 30 * 60_000);
    expect(created.absoluteExpiresAt.getTime()).toBe(t0.getTime() + 120 * 60_000);

    expect(await validateSession(created.rawToken, { store, now: new Date(t0.getTime() + 31 * 60_000) })).toBeNull();

    const t1 = new Date("2030-02-01T11:00:00.000Z");
    const second = await createSession("enr-1", EMAIL, FP_A, "198.51.100.7", "vitest", { store, now: t1 });
    const refreshed = await validateSession(second.rawToken, { store, now: new Date(t1.getTime() + 20 * 60_000) });
    expect(refreshed).not.toBeNull();
    expect(refreshed!.expiresAt.getTime()).toBe(t1.getTime() + 50 * 60_000);
    for (const minutes of [40, 60, 80, 100, 119]) {
      const touched = await validateSession(second.rawToken, { store, now: new Date(t1.getTime() + minutes * 60_000) });
      expect(touched).not.toBeNull();
      expect(touched!.expiresAt.getTime()).toBeLessThanOrEqual(t1.getTime() + 120 * 60_000);
    }
    const capped = await validateSession(second.rawToken, { store, now: new Date(t1.getTime() + 119 * 60_000) });
    expect(capped?.expiresAt.getTime()).toBe(t1.getTime() + 120 * 60_000);
    expect(await validateSession(second.rawToken, { store, now: new Date(t1.getTime() + 121 * 60_000) })).toBeNull();
  });
});

describe("rate limiting and lockout integration", () => {
  it("locks out after 5 failed verifies from one IP with HTTP 429 semantics", async () => {
    const { secret } = await enroll(store);
    for (let i = 0; i < 5; i += 1) {
      await expectTotpError(
        verifyTotpChallenge({
          email: EMAIL,
          code: wrongCode(secret),
          deviceFingerprint: FP_A,
          ip: "203.0.113.10",
          store,
        }),
        "INVALID_CODE",
      );
    }
    const limited = await expectTotpError(
      verifyTotpChallenge({
        email: EMAIL,
        code: freshFutureCode(secret),
        deviceFingerprint: FP_A,
        ip: "203.0.113.10",
        store,
      }),
      "RATE_LIMITED",
    );
    expect(limited.status).toBe(429);
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
    const events = await listAdminTotpEvents({ limit: 100 }, { store });
    expect(events.some((event) => event.event_type === "verify_rate_limited")).toBe(true);
  });

  it("locks out after 10 failed verifies for one email even across different IPs", async () => {
    const { secret } = await enroll(store);
    for (let i = 0; i < 10; i += 1) {
      await expectTotpError(
        verifyTotpChallenge({
          email: EMAIL,
          code: wrongCode(secret),
          deviceFingerprint: FP_A,
          ip: `203.0.114.${i + 1}`,
          store,
        }),
        "INVALID_CODE",
      );
    }
    const limited = await expectTotpError(
      verifyTotpChallenge({
        email: EMAIL,
        code: freshFutureCode(secret),
        deviceFingerprint: FP_A,
        ip: "203.0.114.200",
        store,
      }),
      "RATE_LIMITED",
    );
    expect(limited.status).toBe(429);
  });

  it("triggers the 24 hour lockout after 20 failed verifies in the rolling day", async () => {
    setEnv("ADMIN_TOTP_MAX_ATTEMPTS_PER_5MIN_IP", "1000");
    setEnv("ADMIN_TOTP_MAX_ATTEMPTS_PER_HOUR_EMAIL", "1000");
    const { secret } = await enroll(store);
    for (let i = 0; i < 20; i += 1) {
      await expectTotpError(
        verifyTotpChallenge({
          email: EMAIL,
          code: wrongCode(secret),
          deviceFingerprint: FP_A,
          ip: `203.0.115.${i + 1}`,
          store,
        }),
        "INVALID_CODE",
      );
    }
    const locked = await expectTotpError(
      verifyTotpChallenge({
        email: EMAIL,
        code: freshFutureCode(secret),
        deviceFingerprint: FP_A,
        ip: "203.0.115.200",
        store,
      }),
      "LOCKED_OUT",
    );
    expect(locked.status).toBe(429);
    expect(locked.message).toBe("Too many attempts. Please try again later.");
    const events = await listAdminTotpEvents({ limit: 100 }, { store });
    expect(events.some((event) => event.event_type === "verify_locked_out")).toBe(true);
  });

  it("rate-limits recovery attempts to 3 per hour per IP", async () => {
    await enroll(store);
    for (let i = 0; i < 3; i += 1) {
      await expectTotpError(
        consumeRecoveryCode({
          email: EMAIL,
          code: "AAAA-BBBB",
          newDeviceFingerprint: FP_B,
          ip: "203.0.116.10",
          store,
        }),
        "RECOVERY_CODE_INVALID",
      );
    }
    const limited = await expectTotpError(
      consumeRecoveryCode({
        email: EMAIL,
        code: "AAAA-BBBB",
        newDeviceFingerprint: FP_B,
        ip: "203.0.116.10",
        store,
      }),
      "RATE_LIMITED",
    );
    expect(limited.status).toBe(429);
  });
});

describe("recovery integration", () => {
  it("re-binds the device, invalidates old sessions/device, and keeps one device only", async () => {
    const enrolled = await enroll(store);
    const recoveryCode = enrolled.recoveryCodes[0]!;
    const recovered = await consumeRecoveryCode({
      email: EMAIL,
      code: recoveryCode,
      newDeviceFingerprint: FP_B,
      userAgent: "recovery-agent",
      ip: "198.51.100.20",
      store,
    });
    expect(recovered.ok).toBe(true);
    expect(recovered.newRecoveryCodes).toBeUndefined();
    expect(await validateSession(enrolled.rawToken, { store })).toBeNull();
    expect(await validateSession(recovered.rawToken, { store })).not.toBeNull();

    const active = await getActiveEnrollment(EMAIL, { store });
    expect(active?.device_fingerprint_hash).toBe(FP_B);
    expect(active?.recovery_codes_remaining).toBe(9);

    await expectTotpError(
      verifyTotpChallenge({
        email: EMAIL,
        code: freshFutureCode(enrolled.secret),
        deviceFingerprint: FP_A,
        ip: "198.51.100.21",
        store,
      }),
      "INVALID_DEVICE",
    );
    const verifiedNew = await verifyTotpChallenge({
      email: EMAIL,
      code: freshFutureCode(enrolled.secret),
      deviceFingerprint: FP_B,
      ip: "198.51.100.22",
      store,
    });
    expect(verifiedNew.ok).toBe(true);

    // Same recovery code cannot be consumed twice.
    await expectTotpError(
      consumeRecoveryCode({
        email: EMAIL,
        code: recoveryCode,
        newDeviceFingerprint: FP_A,
        ip: "198.51.100.23",
        store,
      }),
      "RECOVERY_CODE_INVALID",
    );

    const events = await listAdminTotpEvents({ limit: 200 }, { store });
    expect(events.some((event) => event.event_type === "recovery_attempted")).toBe(true);
    expect(events.some((event) => event.event_type === "recovery_success")).toBe(true);
    expect(events.some((event) => event.event_type === "device_re_registered")).toBe(true);
    expect(events.some((event) => event.event_type === "session_revoked")).toBe(true);
  });

  it("regenerates 10 recovery codes when fewer than 3 remain and invalidates old codes", async () => {
    const enrolled = await enroll(store);
    let regenerated: string[] | undefined;
    for (let i = 0; i < 8; i += 1) {
      const result = await consumeRecoveryCode({
        email: EMAIL,
        code: enrolled.recoveryCodes[i]!,
        newDeviceFingerprint: FP_B,
        ip: `198.51.101.${i + 1}`,
        store,
      });
      if (result.newRecoveryCodes) regenerated = result.newRecoveryCodes;
      if (i < 7) expect(result.newRecoveryCodes).toBeUndefined();
    }
    expect(regenerated).toBeDefined();
    expect(regenerated).toHaveLength(10);
    expect(new Set(regenerated).size).toBe(10);
    const active = await getActiveEnrollment(EMAIL, { store });
    expect(active?.recovery_codes_remaining).toBe(10);

    // An unused code from the original batch is now invalid.
    await expectTotpError(
      consumeRecoveryCode({
        email: EMAIL,
        code: enrolled.recoveryCodes[8]!,
        newDeviceFingerprint: FP_A,
        ip: "198.51.101.50",
        store,
      }),
      "RECOVERY_CODE_INVALID",
    );
  });
});

describe("audit, status and secret hygiene", () => {
  it("never persists plaintext secrets, recovery codes or raw session tokens", async () => {
    const enrolled = await enroll(store);
    const fresh = await verifyTotpChallenge({
      email: EMAIL,
      code: freshFutureCode(enrolled.secret),
      deviceFingerprint: FP_A,
      ip: "198.51.100.30",
      store,
    });
    const wrongCodeError = await expectTotpError(
      verifyTotpChallenge({
        email: EMAIL,
        code: wrongCode(enrolled.secret),
        deviceFingerprint: FP_A,
        ip: "198.51.100.31",
        store,
      }),
      "INVALID_CODE",
    );
    expect(wrongCodeError.message).not.toContain(enrolled.secret);

    const persisted = readFileSync(storePath, "utf8");
    expect(persisted).not.toContain(enrolled.secret);
    expect(persisted).not.toContain(enrolled.rawToken);
    expect(persisted).not.toContain(fresh.rawToken);
    for (const recoveryCode of enrolled.recoveryCodes) {
      expect(persisted).not.toContain(recoveryCode);
    }
    const sessionRows = await store.list<AdminTotpSessionRow>("admin_totp_sessions", {});
    expect(sessionRows.length).toBeGreaterThan(0);
    expect(JSON.stringify(sessionRows)).not.toContain(enrolled.rawToken);
    expect(JSON.stringify(sessionRows)).not.toContain(fresh.rawToken);

    const events = await listAdminTotpEvents({ limit: 500 }, { store });
    const serializedEvents = JSON.stringify(events);
    expect(events.length).toBeGreaterThan(0);
    expect(serializedEvents).not.toContain(enrolled.secret);
    expect(serializedEvents).not.toContain(enrolled.rawToken);
    expect(serializedEvents).not.toContain(fresh.rawToken);
    for (const recoveryCode of enrolled.recoveryCodes) {
      expect(serializedEvents).not.toContain(recoveryCode);
    }
    expect(serializedEvents).not.toContain("session_token_hash");
  });

  it("returns non-secret status with enrollment, device, recovery and session metadata", async () => {
    const enrolled = await enroll(store);
    const status = await getAdminTotpStatus(EMAIL, { store, sessionToken: enrolled.rawToken });
    expect(status.hasEnrollment).toBe(true);
    expect(status.enrollmentEmail).toBe(EMAIL);
    expect(status.enrollmentForCurrentUser).toBe(true);
    expect(status.isActive).toBe(true);
    expect(status.deviceRegisteredAt).toBeTruthy();
    expect(status.recoveryCodesRemaining).toBe(10);
    expect(status.activeSessionExpiresAt).toBeTruthy();
    expect(status.encryptionKeyConfigured).toBe(true);
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain(enrolled.secret);
    expect(serialized).not.toContain(enrolled.rawToken);
    for (const recoveryCode of enrolled.recoveryCodes) expect(serialized).not.toContain(recoveryCode);
  });
});
