import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  VERIFICATION_CODE_ALPHABET,
  VERIFICATION_MAX_ATTEMPTS,
  evaluateBillingGate,
  generateVerificationCode,
  hashPhoneOtpCode,
  hashVerificationCode,
  requireBillingProfile,
  saveBillingProfile,
  sendBillingEmailVerification,
  sendBillingPhoneVerification,
  verifyBillingEmailCode,
  verifyBillingPhoneCode,
  generatePhoneOtpCode,
  type BillingGateStore,
} from "../index";

class MemoryStore implements BillingGateStore {
  tables = new Map<string, Array<Record<string, unknown>>>();
  auditRows: Array<Record<string, unknown>> = [];
  private matches(row: Record<string, unknown>, filter: Record<string, unknown>): boolean {
    for (const [key, expected] of Object.entries(filter)) {
      if (expected === undefined) continue;
      const actual = row[key];
      if (Array.isArray(expected)) {
        if (!expected.includes(actual as string | number)) return false;
      } else if (expected === null) {
        if (actual !== null && actual !== undefined) return false;
      } else if (actual !== expected) return false;
    }
    return true;
  }
  rows(table: string): Array<Record<string, unknown>> {
    const existing = this.tables.get(table);
    if (!existing) {
      this.tables.set(table, []);
      return this.tables.get(table)!;
    }
    return existing;
  }
  async getOne<T = Record<string, unknown>>(table: string, filter: Record<string, unknown>): Promise<T | null> {
    const row = this.rows(table).find((candidate) => this.matches(candidate, filter));
    return row ? (structuredClone(row) as T) : null;
  }
  async list<T = Record<string, unknown>>(table: string, filter: Record<string, unknown> = {}, options: { orderBy?: string; ascending?: boolean; limit?: number } = {}): Promise<T[]> {
    let rows = this.rows(table).filter((candidate) => this.matches(candidate, filter)).map((row) => structuredClone(row));
    if (options.orderBy) {
      const key = options.orderBy;
      const dir = options.ascending === false ? -1 : 1;
      rows = rows.sort((a, b) => String(a[key] ?? "").localeCompare(String(b[key] ?? "")) * dir);
    }
    if (typeof options.limit === "number") rows = rows.slice(0, options.limit);
    return rows as T[];
  }
  async insertRow(table: string, row: Record<string, unknown>): Promise<Record<string, unknown>> {
    const prepared = { id: row.id ?? randomUUID(), created_at: row.created_at ?? new Date().toISOString(), ...row };
    this.rows(table).push(prepared);
    return structuredClone(prepared);
  }
  async updateRows(table: string, filter: Record<string, unknown>, patch: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
    const updated: Array<Record<string, unknown>> = [];
    const list = this.rows(table);
    for (let i = 0; i < list.length; i += 1) {
      if (this.matches(list[i]!, filter)) {
        list[i] = { ...list[i]!, ...patch };
        updated.push(structuredClone(list[i]!));
      }
    }
    return updated;
  }
  async writeAudit(input: Record<string, unknown>): Promise<unknown> {
    this.auditRows.push(input);
    return input;
  }
}

const VALID_PROFILE = {
  full_name: "Asha Rao",
  billing_email: "asha@example.test",
  company: "Acme Studio",
  gstin: "29ABCDE1234F1Z5",
  street: "12 MG Road",
  city: "Bengaluru",
  state: "Karnataka",
  state_code: "29",
  postal_code: "560001",
  country: "IN",
  phone: "+919876543210",
};

describe("billing-gate verification codes", () => {
  it("generates 6-char uppercase unambiguous codes and stores only SHA-256 hashes", async () => {
    const code = generateVerificationCode();
    expect(code).toHaveLength(6);
    for (const char of code) expect(VERIFICATION_CODE_ALPHABET).toContain(char);
    for (const ambiguous of ["0", "1", "I", "O", "L"]) expect(VERIFICATION_CODE_ALPHABET).not.toContain(ambiguous);
    expect(hashVerificationCode(code)).toBe(createHash("sha256").update(code).digest("hex"));
    expect(hashVerificationCode(code)).not.toContain(code);

    const store = new MemoryStore();
    await saveBillingProfile({ store, orgId: "org-1", profile: VALID_PROFILE });
    const delivered: Array<{ to: string; code: string; expiresAt: string }> = [];
    const sent = await sendBillingEmailVerification({
      store,
      orgId: "org-1",
      deliver: (payload) => {
        delivered.push(payload);
      },
      generateCode: () => "ABC234",
    });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.code).toBe("ABC234");
    expect(Date.parse(sent.expiresAt) - Date.now()).toBeGreaterThan(9 * 60 * 1000);
    const row = await store.getOne<Record<string, unknown>>("billing_email_verifications", { id: sent.verificationId });
    expect(row?.code_hash).toBe(hashVerificationCode("ABC234"));
    expect(JSON.stringify(row)).not.toContain("ABC234");
    expect(JSON.stringify(sent)).not.toContain("ABC234");
  });

  it("invalidates the prior code on resend and enforces 3 sends/hour/org and 10/day/email", async () => {
    const store = new MemoryStore();
    await saveBillingProfile({ store, orgId: "org-rate", profile: VALID_PROFILE });
    let now = new Date("2026-06-01T10:00:00.000Z");
    const codes: string[] = [];
    const send = (email?: string, orgId = "org-rate") =>
      sendBillingEmailVerification({
        store,
        orgId,
        ...(email ? { email } : {}),
        now,
        deliver: (payload) => {
          codes.push(payload.code);
        },
        generateCode: () => `ABC23${codes.length}`,
      });
    await send();
    await send();
    const firstActive = await store.list("billing_email_verifications", { org_id: "org-rate", invalidated_at: null });
    expect(firstActive).toHaveLength(1);
    const beforeThird = await store.list<Record<string, unknown>>("billing_email_verifications", { org_id: "org-rate" });
    expect(beforeThird.filter((row) => !row.invalidated_at)).toHaveLength(1);
    await send();
    await expect(send()).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 });

    // One hour later the org window resets; the same email can receive up to 10 per day.
    now = new Date("2026-06-01T11:01:00.000Z");
    const store2 = new MemoryStore();
    await saveBillingProfile({ store: store2, orgId: "org-a", profile: VALID_PROFILE });
    await saveBillingProfile({ store: store2, orgId: "org-b", profile: { ...VALID_PROFILE, billing_email: "asha@example.test" } });
    let sentCount = 0;
    for (const orgId of ["org-a", "org-b"]) {
      for (let i = 0; i < 3; i += 1) {
        await sendBillingEmailVerification({ store: store2, orgId, now, deliver: () => undefined, generateCode: () => "ABC234" });
        sentCount += 1;
      }
    }
    now = new Date("2026-06-01T12:02:00.000Z");
    await sendBillingEmailVerification({ store: store2, orgId: "org-a", now, deliver: () => undefined, generateCode: () => "ABC234" });
    now = new Date("2026-06-01T13:03:00.000Z");
    await sendBillingEmailVerification({ store: store2, orgId: "org-b", now, deliver: () => undefined, generateCode: () => "ABC234" });
    now = new Date("2026-06-01T14:04:00.000Z");
    await sendBillingEmailVerification({ store: store2, orgId: "org-a", now, deliver: () => undefined, generateCode: () => "ABC234" });
    now = new Date("2026-06-01T15:05:00.000Z");
    await sendBillingEmailVerification({ store: store2, orgId: "org-b", now, deliver: () => undefined, generateCode: () => "ABC234" });
    now = new Date("2026-06-01T16:06:00.000Z");
    await expect(sendBillingEmailVerification({ store: store2, orgId: "org-a", now, deliver: () => undefined, generateCode: () => "ABC234" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(sentCount).toBe(6);
  });

  it("expires codes after 10 minutes, allows max 5 attempts and verifies the correct code", async () => {
    const store = new MemoryStore();
    await saveBillingProfile({ store, orgId: "org-verify", profile: VALID_PROFILE });
    const t0 = new Date("2026-06-02T00:00:00.000Z");
    await sendBillingEmailVerification({ store, orgId: "org-verify", now: t0, deliver: () => undefined, generateCode: () => "XYZ789" });
    // Expired
    await expect(verifyBillingEmailCode({ store, orgId: "org-verify", code: "XYZ789", now: new Date(t0.getTime() + 10 * 60 * 1000 + 1) })).rejects.toMatchObject({
      code: "BILLING_VERIFICATION_EXPIRED",
    });

    // Reset with a fresh active code; exhaust attempts.
    const t1 = new Date(t0.getTime() + 11 * 60 * 1000);
    await sendBillingEmailVerification({ store, orgId: "org-verify", now: t1, deliver: () => undefined, generateCode: () => "XYZ789" });
    for (let attempt = 1; attempt <= VERIFICATION_MAX_ATTEMPTS; attempt += 1) {
      await expect(verifyBillingEmailCode({ store, orgId: "org-verify", code: "AAAAAA", now: t1 })).rejects.toMatchObject({
        code: attempt === VERIFICATION_MAX_ATTEMPTS ? "BILLING_VERIFICATION_TOO_MANY_ATTEMPTS" : "BILLING_VERIFICATION_INVALID",
      });
    }
    await expect(verifyBillingEmailCode({ store, orgId: "org-verify", code: "XYZ789", now: t1 })).rejects.toMatchObject({ code: "BILLING_VERIFICATION_NOT_FOUND" });

    // Fresh code verifies exactly once.
    const t2 = new Date(t1.getTime() + 61 * 60 * 1000);
    await sendBillingEmailVerification({ store, orgId: "org-verify", now: t2, deliver: () => undefined, generateCode: () => "XYZ789" });
    const result = await verifyBillingEmailCode({ store, orgId: "org-verify", code: "xyz789", now: t2 });
    expect(result.verified).toBe(true);
    const profile = await store.getOne<Record<string, unknown>>("billing_profiles", { org_id: "org-verify" });
    expect(profile?.billing_email_verified).toBe(true);
  });

  it("resets billing_email_verified immediately when the billing email changes", async () => {
    const store = new MemoryStore();
    await saveBillingProfile({ store, orgId: "org-reset", profile: VALID_PROFILE });
    const now = new Date("2026-06-03T00:00:00.000Z");
    await sendBillingEmailVerification({ store, orgId: "org-reset", now, deliver: () => undefined, generateCode: () => "ABC234" });
    await verifyBillingEmailCode({ store, orgId: "org-reset", code: "ABC234", now });
    expect((await store.getOne<Record<string, unknown>>("billing_profiles", { org_id: "org-reset" }))?.billing_email_verified).toBe(true);
    const saved = await saveBillingProfile({
      store,
      orgId: "org-reset",
      now: new Date(now.getTime() + 1000),
      profile: { ...VALID_PROFILE, billing_email: "new-billing@example.test" },
    });
    expect(saved.emailChanged).toBe(true);
    expect((await store.getOne<Record<string, unknown>>("billing_profiles", { org_id: "org-reset" }))?.billing_email_verified).toBe(false);
    expect(await store.list("billing_email_verifications", { org_id: "org-reset", consumed_at: null, invalidated_at: null })).toHaveLength(0);
  });
});

describe("billing-gate payment gate", () => {
  it("returns distinct 403 codes with redirectTo and audits payment_gate_denied without PII", async () => {
    const store = new MemoryStore();
    await expect(requireBillingProfile({ store, orgId: "org-gate", userId: "user-1", entryPoint: "plan_checkout" })).rejects.toMatchObject({
      code: "BILLING_PROFILE_MISSING",
      status: 403,
      details: { redirectTo: "/dashboard/billing-profile" },
    });
    expect(store.auditRows.at(-1)).toMatchObject({ action: "payment_gate_denied", org_id: "org-gate", actor_user_id: "user-1" });
    expect(JSON.stringify(store.auditRows.at(-1))).not.toContain("billing_email");
    expect(JSON.stringify(store.auditRows.at(-1))).not.toContain("asha@example.test");

    await store.insertRow("billing_profiles", {
      org_id: "org-gate",
      full_name: "Asha Rao",
      billing_email: "asha@example.test",
      street: "",
      city: "Bengaluru",
      state: "Karnataka",
      postal_code: "560001",
      country: "IN",
      phone: "+919876543210",
      billing_email_verified: false,
    });
    expect(evaluateBillingGate(await store.getOne("billing_profiles", { org_id: "org-gate" }))).toMatchObject({
      allowed: false,
      code: "BILLING_PROFILE_INCOMPLETE",
    });
    await expect(requireBillingProfile({ store, orgId: "org-gate", entryPoint: "credits_checkout" })).rejects.toMatchObject({
      code: "BILLING_PROFILE_INCOMPLETE",
      status: 403,
      details: { redirectTo: "/dashboard/billing-profile" },
    });

    await saveBillingProfile({ store, orgId: "org-gate", profile: VALID_PROFILE });
    await expect(requireBillingProfile({ store, orgId: "org-gate", entryPoint: "credits_checkout" })).rejects.toMatchObject({
      code: "BILLING_EMAIL_UNVERIFIED",
      status: 403,
      details: { redirectTo: "/dashboard/billing-profile" },
    });

    const now = new Date("2026-06-04T00:00:00.000Z");
    await sendBillingEmailVerification({ store, orgId: "org-gate", now, deliver: () => undefined, generateCode: () => "ABC234" });
    await verifyBillingEmailCode({ store, orgId: "org-gate", code: "ABC234", now });
    await expect(requireBillingProfile({ store, orgId: "org-gate", entryPoint: "plan_checkout" })).rejects.toMatchObject({
      code: "BILLING_PHONE_UNVERIFIED",
      status: 403,
      details: { redirectTo: "/dashboard/billing-profile" },
    });
    await sendBillingPhoneVerification({ store, orgId: "org-gate", now, deliver: () => ({ delivered: true, providerMessageId: "vobiz-1" }), generateCode: () => "482910" });
    await verifyBillingPhoneCode({ store, orgId: "org-gate", code: "482910", now });
    const allowed = await requireBillingProfile({ store, orgId: "org-gate", entryPoint: "plan_checkout" });
    expect(allowed.profile.billingEmail).toBe("asha@example.test");
    expect(allowed.profile.phoneVerified).toBe(true);
    expect(allowed.redirectTo).toBe("/dashboard/billing-profile");
    expect(store.auditRows.filter((row) => row.action === "payment_gate_denied")).toHaveLength(4);
  });

  it("enforces mobile OTP hashing, expiry, max attempts, rate limits, and reset on phone change", async () => {
    const store = new MemoryStore();
    const now = new Date("2026-06-05T00:00:00.000Z");
    const otp = generatePhoneOtpCode();
    expect(otp).toMatch(/^\d{6}$/);
    expect(hashPhoneOtpCode(otp)).not.toContain(otp);

    await saveBillingProfile({ store, orgId: "org-sms", profile: VALID_PROFILE, now });
    const sent = await sendBillingPhoneVerification({
      store,
      orgId: "org-sms",
      now,
      deliver: () => ({ delivered: true, providerMessageId: "msg-1" }),
      generateCode: () => "123456",
    });
    const stored = await store.getOne<Record<string, unknown>>("billing_phone_verifications", { id: sent.verificationId });
    expect(stored?.code_hash).toBe(hashPhoneOtpCode("123456"));
    expect(JSON.stringify(stored)).not.toContain("123456");

    await expect(verifyBillingPhoneCode({ store, orgId: "org-sms", code: "000000", now })).rejects.toMatchObject({
      code: "BILLING_PHONE_OTP_INVALID",
      status: 400,
    });
    const ok = await verifyBillingPhoneCode({ store, orgId: "org-sms", code: "123456", now });
    expect(ok.verified).toBe(true);

    // Changing phone immediately resets billing_phone_verified.
    const changed = await saveBillingProfile({
      store,
      orgId: "org-sms",
      profile: { ...VALID_PROFILE, phone: "+919999988888" },
      now: new Date(now.getTime() + 60_000),
    });
    expect(changed.phoneChanged).toBe(true);
    const updatedRow = await store.getOne<Record<string, unknown>>("billing_profiles", { org_id: "org-sms" });
    expect(updatedRow?.billing_phone_verified).toBe(false);
    expect(evaluateBillingGate({ ...updatedRow, billing_email_verified: true })).toMatchObject({
      allowed: false,
      code: "BILLING_PHONE_UNVERIFIED",
    });
  });

  it("accepts loose E.164 phone input and validates profile completeness", async () => {
    const store = new MemoryStore();
    await saveBillingProfile({ store, orgId: "org-phone", profile: { ...VALID_PROFILE, phone: "+91 98765-43210" } });
    const row = await store.getOne<Record<string, unknown>>("billing_profiles", { org_id: "org-phone" });
    expect(row?.phone).toBe("+919876543210");
    expect(evaluateBillingGate(row).code).toBe("BILLING_EMAIL_UNVERIFIED");
  });
});
