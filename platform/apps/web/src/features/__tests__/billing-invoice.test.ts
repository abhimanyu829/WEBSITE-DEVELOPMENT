vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requireAdminTotpSession: async () => ({
      id: "test-totp-session",
      enrollmentId: "test-enrollment",
      email: "demo@abhibhideveloper.tech",
      deviceFingerprintHash: "a".repeat(64),
      createdAt: new Date(),
      lastActivityAt: new Date(),
      expiresAt: new Date(Date.now() + 1_800_000),
      absoluteExpiresAt: new Date(Date.now() + 7_200_000),
    }),
  };
});

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

let tempDir = "";
let storeModule: typeof import("@getlayers/db");
let authModule: typeof import("@/lib/auth");
let profileModule: typeof import("@/features/billing/profile");
let billingModule: typeof import("@/lib/services/billing");
let invoicesModule: typeof import("@/features/billing/invoices");
let permissionsModule: typeof import("@/features/billing/permissions");
let checkoutRoute: typeof import("@/app/api/billing/checkout/route");
let creditsCheckoutRoute: typeof import("@/app/api/credits/checkout/route");
let profileRoute: typeof import("@/app/api/billing-profile/route");
let sendVerificationRoute: typeof import("@/app/api/billing-profile/send-verification/route");
let verifyRoute: typeof import("@/app/api/billing-profile/verify/route");
let invoicePdfRoute: typeof import("@/app/api/invoices/[id]/pdf/route");
let companySettingsRoute: typeof import("@/app/api/admin/billing/company-settings/route");
let adminVoidRoute: typeof import("@/app/api/admin/invoices/[id]/void/route");
let adminRefundRoute: typeof import("@/app/api/admin/invoices/[id]/refund/route");

const PROFILE_PAYLOAD = {
  fullName: "Asha Rao",
  billingEmail: "asha@example.test",
  companyName: "Acme Studio",
  gstin: "29ABCDE1234F1Z5",
  street: "12 MG Road",
  city: "Bengaluru",
  state: "Karnataka",
  stateCode: "29",
  postalCode: "560001",
  country: "IN",
  phone: "+91 98765 43210",
};

function ctx<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-billing-invoice-"));
  setEnv("LOCAL_DATA_FILE", join(tempDir, "store.json"));
  setEnv("ALLOW_DEMO_MODE", "true");
  setEnv("SUPABASE_URL", undefined);
  setEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
  setEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", undefined);
  setEnv("CLERK_SECRET_KEY", undefined);
  setEnv("RAZORPAY_KEY_ID", undefined);
  setEnv("RAZORPAY_KEY_SECRET", undefined);
  setEnv("RAZORPAY_WEBHOOK_SECRET", undefined);
  setEnv("CRON_SECRET", "test-cron-secret");
  setEnv("PREVIEW_TOKEN_SECRET", "test-preview-secret-value");
  setEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  setEnv("BILLING_EMAIL_WEBHOOK_URL", undefined);
  setEnv("BILLING_EMAIL_WEBHOOK_TOKEN", undefined);
  storeModule = await import("@getlayers/db");
  storeModule.resetStoreCache();
  authModule = await import("@/lib/auth");
  profileModule = await import("@/features/billing/profile");
  billingModule = await import("@/lib/services/billing");
  invoicesModule = await import("@/features/billing/invoices");
  permissionsModule = await import("@/features/billing/permissions");
  checkoutRoute = await import("@/app/api/billing/checkout/route");
  creditsCheckoutRoute = await import("@/app/api/credits/checkout/route");
  profileRoute = await import("@/app/api/billing-profile/route");
  sendVerificationRoute = await import("@/app/api/billing-profile/send-verification/route");
  verifyRoute = await import("@/app/api/billing-profile/verify/route");
  invoicePdfRoute = await import("@/app/api/invoices/[id]/pdf/route");
  companySettingsRoute = await import("@/app/api/admin/billing/company-settings/route");
  adminVoidRoute = await import("@/app/api/admin/invoices/[id]/void/route");
  adminRefundRoute = await import("@/app/api/admin/invoices/[id]/refund/route");
});

afterAll(() => {
  for (const [key, value] of savedEnv.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  storeModule?.resetStoreCache();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Secure Billing Profile Gate — payment integration and API denial", () => {
  it("blocks checkout APIs with 403 and redirectTo before profile/verification, auditing payment_gate_denied", async () => {
    const checkoutResponse = await checkoutRoute.POST(
      new Request("http://localhost/api/billing/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan: "pro", billingOption: "monthly" }),
      }),
    );
    expect(checkoutResponse.status).toBe(403);
    const checkoutBody = (await checkoutResponse.json()) as { error: { code: string; details?: { redirectTo?: string } } };
    expect(checkoutBody.error.code).toBe("BILLING_PROFILE_MISSING");
    expect(checkoutBody.error.details?.redirectTo).toBe("/dashboard/billing-profile");

    const creditsResponse = await creditsCheckoutRoute.POST(
      new Request("http://localhost/api/credits/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ packageId: "not-important" }),
      }),
    );
    // Gate runs before package lookup, so the denial is identical.
    expect(creditsResponse.status).toBe(403);
    const creditsBody = (await creditsResponse.json()) as { error: { code: string } };
    expect(creditsBody.error.code).toBe("BILLING_PROFILE_MISSING");

    const store = storeModule.getStore();
    const audits = await store.list<Record<string, unknown>>("audit_logs", { action: "payment_gate_denied" });
    expect(audits.length).toBeGreaterThanOrEqual(2);
    const serialized = JSON.stringify(audits);
    expect(serialized).not.toContain("@example.test");
    expect(serialized).not.toContain("98765");
    expect(serialized).toContain("plan_checkout");
    expect(serialized).toContain("credits_checkout");
  });

  it("runs the full profile save -> email code -> verify -> unblock flow without leaking codes or PII", async () => {
    const auth = await authModule.getAuthContext();
    expect(auth.securityPermissions).toEqual(expect.arrayContaining(["billing.company.manage", "invoices.manage", "invoices.void", "invoices.refund", "invoices.export"]));

    const saveResponse = await profileRoute.PUT(
      new Request("http://localhost/api/billing-profile", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(PROFILE_PAYLOAD),
      }),
    );
    expect(saveResponse.status).toBe(200);
    const saved = (await saveResponse.json()) as { data: { complete: boolean; verified: boolean; profile: { billingEmail: string; phone: string } } };
    expect(saved.data.complete).toBe(true);
    expect(saved.data.verified).toBe(false);
    expect(saved.data.profile.billingEmail).toBe("asha@example.test");
    expect(saved.data.profile.phone).toBe("+919876543210");

    // Still blocked: unverified email.
    const unverified = await checkoutRoute.POST(
      new Request("http://localhost/api/billing/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan: "pro", billingOption: "monthly" }),
      }),
    );
    expect(unverified.status).toBe(403);
    const unverifiedBody = (await unverified.json()) as { error: { code: string; details?: { redirectTo?: string } } };
    expect(unverifiedBody.error.code).toBe("BILLING_EMAIL_UNVERIFIED");
    expect(unverifiedBody.error.details?.redirectTo).toBe("/dashboard/billing-profile");

    // Route send-verification never returns the code (demo simulated delivery).
    const sendRouteResponse = await sendVerificationRoute.POST(
      new Request("http://localhost/api/billing-profile/send-verification", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(sendRouteResponse.status).toBe(200);
    const sendRouteJson = (await sendRouteResponse.json()) as { data: Record<string, unknown> };
    expect(Object.keys(sendRouteJson.data)).not.toContain("code");
    expect(Object.keys(sendRouteJson.data)).not.toContain("verificationCode");
    expect(sendRouteJson.data.expiresAt).toBeTruthy();
    expect(JSON.stringify(sendRouteJson)).not.toContain("code_hash");

    // Capture the next code via injected delivery.
    let capturedCode = "";
    await profileModule.requestBillingEmailVerification({
      orgId: auth.orgId,
      userId: auth.userId,
      deliver: (payload) => {
        capturedCode = payload.code;
      },
    });
    expect(capturedCode).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    const store = storeModule.getStore();
    const verificationRows = await store.list<Record<string, unknown>>("billing_email_verifications", { org_id: auth.orgId });
    expect(JSON.stringify(verificationRows)).not.toContain(capturedCode);
    const activeRow = verificationRows.find((row) => !row.invalidated_at && !row.consumed_at);
    expect(activeRow?.code_hash).toHaveLength(64);
    expect(activeRow?.code_hash).not.toBe(capturedCode);

    const wrong = await verifyRoute.POST(
      new Request("http://localhost/api/billing-profile/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "AAAAAA" }),
      }),
    );
    expect(wrong.status).toBe(400);
    const verified = await verifyRoute.POST(
      new Request("http://localhost/api/billing-profile/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: capturedCode }),
      }),
    );
    expect(verified.status).toBe(200);
    expect(((await verified.json()) as { data: { verified: boolean } }).data.verified).toBe(true);

    // Checkout now passes the gate (demo mode returns a demo activation session).
    const allowed = await checkoutRoute.POST(
      new Request("http://localhost/api/billing/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan: "pro", billingOption: "monthly" }),
      }),
    );
    expect(allowed.status).toBe(200);
    const allowedBody = (await allowed.json()) as { data: { mode: string } };
    expect(allowedBody.data.mode).toBe("demo");

    // Changing billing email immediately resets verification and re-blocks checkout.
    const changedResponse = await profileRoute.PUT(
      new Request("http://localhost/api/billing-profile", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...PROFILE_PAYLOAD, billingEmail: "new-billing@example.test" }),
      }),
    );
    expect(changedResponse.status).toBe(200);
    const changed = (await changedResponse.json()) as { data: { verified: boolean; emailChanged: boolean } };
    expect(changed.data.verified).toBe(false);
    expect(changed.data.emailChanged).toBe(true);

    const blockedAgain = await checkoutRoute.POST(
      new Request("http://localhost/api/billing/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan: "pro", billingOption: "monthly" }),
      }),
    );
    expect(blockedAgain.status).toBe(403);
    expect(((await blockedAgain.json()) as { error: { code: string } }).error.code).toBe("BILLING_EMAIL_UNVERIFIED");

    // Re-verify the new billing email (service directly; independent of hour window? this is send #3 for the org).
    let newCode = "";
    await profileModule.requestBillingEmailVerification({
      orgId: auth.orgId,
      userId: auth.userId,
      deliver: (payload) => {
        newCode = payload.code;
      },
    });
    await profileModule.verifyOrgBillingEmail({ orgId: auth.orgId, userId: auth.userId, code: newCode });
    const status = await profileModule.getBillingProfileForOrg(auth.orgId);
    expect(status.verified).toBe(true);

    // Gate denials never carried billing PII into audit metadata.
    const denials = await store.list<Record<string, unknown>>("audit_logs", { action: "payment_gate_denied" });
    const denialText = JSON.stringify(denials);
    expect(denialText).not.toContain("asha@example.test");
    expect(denialText).not.toContain("new-billing@example.test");
    expect(denialText).not.toContain("9876543210");
    expect(denialText).not.toContain("MG Road");
  });
});

describe("Invoice system — webhook hook, tenant isolation, signed URLs, admin lifecycle", () => {
  it("generates an idempotent invoice with PDF/email, tenant isolation and 15-minute signed URL", async () => {
    const auth = await authModule.getAuthContext();
    const before = Date.now();
    const hook = await invoicesModule.handlePaymentSuccessInvoice({
      orgId: auth.orgId,
      userId: auth.userId,
      paymentId: "pay_webhook_001",
      orderId: "order_webhook_001",
      paymentKind: "plan_order",
      amountInr: 2499,
      description: "Pro plan (monthly)",
      paidAt: new Date().toISOString(),
    });
    expect(hook?.created).toBe(true);
    expect(hook?.invoiceId).toBeTruthy();
    const duplicate = await invoicesModule.handlePaymentSuccessInvoice({
      orgId: auth.orgId,
      userId: auth.userId,
      paymentId: "pay_webhook_001",
      orderId: "order_webhook_001",
      paymentKind: "plan_order",
      amountInr: 2499,
      description: "Pro plan (monthly)",
    });
    expect(duplicate?.created).toBe(false);
    expect(duplicate?.invoiceId).toBe(hook?.invoiceId);

    const detail = await invoicesModule.getOrgInvoiceDetail(auth.orgId, hook!.invoiceId);
    expect(detail).not.toBeNull();
    const { invoice, lineItems, events } = detail!;
    expect(invoice.invoice_number).toMatch(/^ABD\/\d{4}-\d{2}\/0001$/);
    expect(Number(invoice.total_amount)).toBe(2499);
    expect(invoice.pdf_status).toBe("generated");
    expect(invoice.pdf_storage_path).toMatch(/^orgs\/.+\/invoices\/.+\.pdf$/);
    expect(invoice.pdf_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(invoice.email_status).toBe("sent");
    expect(lineItems).toHaveLength(1);
    expect(events.map((event) => event.event_type)).toEqual(expect.arrayContaining(["issued", "pdf_generated", "email_sent"]));
    expect(await storeModule.getStore().list("invoices", { razorpay_payment_id: "pay_webhook_001" })).toHaveLength(1);

    // Tenant isolation: another workspace cannot read the invoice or mint a URL.
    expect(await invoicesModule.getOrgInvoiceDetail("org-other-tenant", invoice.id)).toBeNull();
    await expect(invoicesModule.getInvoiceForDownload("org-other-tenant", invoice.id)).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // User signed URL: 15 minutes max, PDF bytes readable only with the signed token.
    const authDemo = await authModule.getAuthContext();
    const urlResponse = await invoicePdfRoute.GET(new Request(`http://localhost/api/invoices/${invoice.id}/pdf`), ctx({ id: invoice.id }));
    expect(authDemo.isDemo).toBe(true);
    expect(urlResponse.status).toBe(200);
    const urlBody = (await urlResponse.json()) as { data: { url: string; expiresAt: string; expiresInSeconds: number } };
    expect(urlBody.data.expiresInSeconds).toBe(900);
    expect(Date.parse(urlBody.data.expiresAt) - before).toBeLessThanOrEqual(15 * 60 * 1000 + 5000);
    const signedUrl = new URL(urlBody.data.url);
    const token = signedUrl.searchParams.get("token")!;
    const expires = signedUrl.searchParams.get("expires")!;
    const pdfResponse = await invoicePdfRoute.GET(
      new Request(`http://localhost/api/invoices/${invoice.id}/pdf?token=${encodeURIComponent(token)}&expires=${expires}`),
      ctx({ id: invoice.id }),
    );
    expect(pdfResponse.status).toBe(200);
    expect(pdfResponse.headers.get("content-type")).toBe("application/pdf");
    const pdfBytes = new Uint8Array(await pdfResponse.arrayBuffer());
    expect(Buffer.from(pdfBytes.subarray(0, 8)).toString("latin1")).toContain("%PDF-1.");
    expect(Buffer.from(pdfBytes).toString("latin1")).toContain(invoice.invoice_number);

    // Expired / tampered token is rejected.
    await expect(
      invoicesModule.readLocalInvoicePdfForRoute({ orgId: auth.orgId, invoiceId: invoice.id, token, expires: String(Math.floor(Date.now() / 1000) - 1) }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(
      invoicesModule.readLocalInvoicePdfForRoute({ orgId: auth.orgId, invoiceId: invoice.id, token: "00".repeat(32), expires }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    // Append-only invoice/billing events contain no billing PII.
    const store = storeModule.getStore();
    const invoiceEvents = await store.list("invoice_events", {});
    const profileEvents = await store.list("billing_profile_events", {});
    const eventText = JSON.stringify(invoiceEvents) + JSON.stringify(profileEvents);
    expect(eventText).not.toContain("new-billing@example.test");
    expect(eventText).not.toContain("9876543210");
    expect(eventText).not.toContain("MG Road");
  });

  it("requires break-glass MFA/dual approval + reason to void/refund, audits, and enforces permissions", async () => {
    const auth = await authModule.getAuthContext();
    const store = storeModule.getStore();
    const hook = await invoicesModule.handlePaymentSuccessInvoice({
      orgId: auth.orgId,
      userId: auth.userId,
      paymentId: "pay_admin_void_001",
      paymentKind: "plan_order",
      amountInr: 1180,
      description: "Credits pack",
    });
    const invoiceId = hook!.invoiceId;

    // Missing break-glass request -> rejected and invoice unchanged.
    const missingBreakGlass = await adminVoidRoute.POST(
      new Request(`http://localhost/api/admin/invoices/${invoiceId}/void`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "Duplicate payment", breakGlassRequestId: "missing-request" }),
      }),
      ctx({ id: invoiceId }),
    );
    expect([403, 404]).toContain(missingBreakGlass.status);

    // Break-glass without a second approver -> rejected.
    const singleApprover = await store.insertRow("security_break_glass_requests", {
      org_id: auth.orgId,
      admin_user_id: auth.userId,
      permission: "invoices.void",
      target_type: "invoice",
      target_id: invoiceId,
      justification: "void duplicate",
      mfa_verified: true,
      status: "approved",
      second_approver_id: null,
      approved_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      used_at: null,
      metadata: {},
    });
    const noDual = await adminVoidRoute.POST(
      new Request(`http://localhost/api/admin/invoices/${invoiceId}/void`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "Duplicate payment", breakGlassRequestId: String(singleApprover.id) }),
      }),
      ctx({ id: invoiceId }),
    );
    expect(noDual.status).toBe(403);

    // Valid MFA + dual-approved break-glass succeeds and audits.
    const bg = await store.insertRow("security_break_glass_requests", {
      org_id: auth.orgId,
      admin_user_id: auth.userId,
      permission: "invoices.void",
      target_type: "invoice",
      target_id: invoiceId,
      justification: "void duplicate invoice",
      mfa_verified: true,
      status: "approved",
      second_approver_id: "admin-2",
      approved_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      used_at: null,
      metadata: { dualApprovalRequired: true },
    });
    const voidResponse = await adminVoidRoute.POST(
      new Request(`http://localhost/api/admin/invoices/${invoiceId}/void`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "Duplicate payment confirmed", breakGlassRequestId: String(bg.id) }),
      }),
      ctx({ id: invoiceId }),
    );
    expect(voidResponse.status).toBe(200);
    const voided = (await voidResponse.json()) as { data: { invoice: { status: string; total_amount: number; void_reason: string } } };
    expect(voided.data.invoice.status).toBe("void");
    expect(Number(voided.data.invoice.total_amount)).toBe(1180);
    expect(voided.data.invoice.void_reason).toBe("Duplicate payment confirmed");
    const auditRows = await store.list<Record<string, unknown>>("audit_logs", { action: "admin.invoice.voided" });
    expect(auditRows.some((row) => row.resource_id === invoiceId)).toBe(true);
    expect(JSON.stringify(auditRows.at(-1))).toContain("Duplicate payment confirmed");
    // Break-glass request is single-use.
    expect(await store.getOne("security_break_glass_requests", { id: String(bg.id) })).toMatchObject({ used_at: expect.any(String) });

    // Refund a second invoice with MFA + dual approval + amount + reason.
    const hook2 = await invoicesModule.handlePaymentSuccessInvoice({
      orgId: auth.orgId,
      paymentKind: "credit_package",
      paymentId: "pay_admin_refund_001",
      amountInr: 2360,
      description: "Credits pack 2",
    });
    const invoice2 = hook2!.invoiceId;
    const bgRefund = await store.insertRow("security_break_glass_requests", {
      org_id: auth.orgId,
      admin_user_id: auth.userId,
      permission: "invoices.refund",
      target_type: "invoice",
      target_id: invoice2,
      justification: "customer refund",
      mfa_verified: true,
      status: "approved",
      second_approver_id: "admin-3",
      approved_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      used_at: null,
      metadata: {},
    });
    const refundResponse = await adminRefundRoute.POST(
      new Request(`http://localhost/api/admin/invoices/${invoice2}/refund`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "Customer requested refund", breakGlassRequestId: String(bgRefund.id), amount: 1000 }),
      }),
      ctx({ id: invoice2 }),
    );
    expect(refundResponse.status).toBe(200);
    const refunded = (await refundResponse.json()) as { data: { invoice: { status: string; refund_amount: number; total_amount: number } } };
    expect(refunded.data.invoice.status).toBe("refunded");
    expect(Number(refunded.data.invoice.refund_amount)).toBe(1000);
    expect(Number(refunded.data.invoice.total_amount)).toBe(2360);
    expect(await store.list("audit_logs", { action: "admin.invoice.refunded" })).toHaveLength(1);

    // Permission enforcement helper.
    const nonAdmin: import("@getlayers/shared").AuthContext = {
      ...auth,
      isPlatformAdmin: true,
      isElevatedAdmin: false,
      securityPermissions: ["invoices.manage"],
    };
    expect(() => permissionsModule.assertBillingPermission(nonAdmin, "invoices.void")).toThrow(/required/);
    expect(permissionsModule.assertBillingPermission(auth, "invoices.void")).toBeUndefined();
  });

  it("reconciles paid legacy payments, retries failed delivery and updates company billing settings", async () => {
    const auth = await authModule.getAuthContext();
    const store = storeModule.getStore();
    const earlier = await store.list<Record<string, unknown>>("invoices", {});
    const countBefore = earlier.length;
    await store.insertRow("billing_invoices", {
      org_id: auth.orgId,
      provider: "razorpay",
      provider_invoice_id: null,
      provider_payment_id: "pay_legacy_reconcile_001",
      provider_order_id: "order_legacy_001",
      plan_key: "pro",
      description: "Pro plan (yearly)",
      amount: 24990,
      currency: "INR",
      status: "paid",
      invoice_url: null,
      issued_at: new Date().toISOString(),
      paid_at: new Date().toISOString(),
      metadata: {},
    });
    const reconciled = await invoicesModule.reconcilePaidInvoices();
    expect(reconciled.generated).toBeGreaterThanOrEqual(1);
    const legacyInvoice = await store.getOne<Record<string, unknown>>("invoices", { razorpay_payment_id: "pay_legacy_reconcile_001" });
    expect(legacyInvoice).not.toBeNull();
    expect(Number(legacyInvoice?.total_amount)).toBe(24990);
    expect((await store.list("invoices", {})).length).toBe(countBefore + 1);
    // Re-running reconciliation is idempotent.
    const second = await invoicesModule.reconcilePaidInvoices();
    expect(second.generated).toBe(0);
    expect((await store.list("invoices", {})).length).toBe(countBefore + 1);

    // Simulate a failed PDF/email delivery and verify retry worker recovers it using backoff metadata.
    const failedInvoice = legacyInvoice as unknown as import("@getlayers/invoicing").InvoiceRecord;
    await store.updateRows(
      "invoices",
      { id: failedInvoice.id },
      {
        pdf_status: "failed",
        pdf_storage_path: null,
        pdf_next_retry_at: new Date(Date.now() - 1000).toISOString(),
        pdf_attempts: 1,
        email_status: "failed",
        email_next_retry_at: new Date(Date.now() - 1000).toISOString(),
        email_attempts: 1,
      },
    );
    const retry = await invoicesModule.retryPendingInvoiceDeliveries();
    expect(retry.processed).toBeGreaterThanOrEqual(1);
    const recovered = await store.getOne<Record<string, unknown>>("invoices", { id: failedInvoice.id });
    expect(recovered?.pdf_status).toBe("generated");
    expect(recovered?.email_status).toBe("sent");
    expect(String(recovered?.pdf_storage_path)).toMatch(/^orgs\/.+\.pdf$/);

    // Admin company billing settings route (GET + PUT) and admin audit.
    const getSettings = await companySettingsRoute.GET();
    expect(getSettings.status).toBe(200);
    const getBody = (await getSettings.json()) as { data: { settings: { legal_name: string; invoice_prefix: string } } };
    expect(getBody.data.settings.legal_name).toBeTruthy();
    const putSettings = await companySettingsRoute.PUT(
      new Request("http://localhost/api/admin/billing/company-settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ legalName: "Acme Billing Pvt Ltd", gstin: "29AAACS1234A1Z5", stateCode: "29", invoicePrefix: "ACME", defaultGstRate: 18 }),
      }),
    );
    expect(putSettings.status).toBe(200);
    const putBody = (await putSettings.json()) as { data: { settings: { legal_name: string; invoice_prefix: string; gstin: string } } };
    expect(putBody.data.settings.legal_name).toBe("Acme Billing Pvt Ltd");
    expect(putBody.data.settings.invoice_prefix).toBe("ACME");
    expect(putBody.data.settings.gstin).toBe("29AAACS1234A1Z5");
    const settingsAudit = await store.list<Record<string, unknown>>("audit_logs", { action: "admin.billing.company_settings_updated" });
    expect(settingsAudit.length).toBeGreaterThanOrEqual(1);
  });
});

describe("Schema, migration and permission invariants", () => {
  it("ships all eight new tables with explicit RLS ENABLE + FORCE, mirrored migrations and new permissions", () => {
    const root = process.cwd();
    const platformRoot = root.endsWith("apps/web") || root.includes("apps\\web") ? join(root, "..", "..") : root;
    const dirs = [join(platformRoot, "supabase", "migrations"), join(platformRoot, "packages", "db", "supabase", "migrations")];
    const tables = [
      "billing_profiles",
      "billing_email_verifications",
      "company_billing_settings",
      "billing_profile_events",
      "invoice_number_sequences",
      "invoices",
      "invoice_line_items",
      "invoice_events",
    ];
    for (const dir of dirs) {
      const sql = [
        readFileSync(join(dir, "4700_billing_profile_gate.sql"), "utf8"),
        readFileSync(join(dir, "4701_invoices.sql"), "utf8"),
      ].join("\n");
      for (const table of tables) {
        expect(sql).toContain(`create table if not exists public.${table}`);
        expect(sql.toLowerCase()).toContain(`alter table public.${table} enable row level security`);
        expect(sql.toLowerCase()).toContain(`alter table public.${table} force row level security`);
      }
      // Append-only logs intentionally have no update/delete tenant policy.
      expect(sql).not.toMatch(/billing_profile_events[\s\S]*?for (update|delete) to authenticated/);
      expect(sql).not.toMatch(/create policy[^\n]*invoice_events[^\n]*for (update|delete)/);
    }
    const a = readFileSync(join(dirs[0]!, "4700_billing_profile_gate.sql"), "utf8");
    const b = readFileSync(join(dirs[1]!, "4700_billing_profile_gate.sql"), "utf8");
    expect(a).toBe(b);
    const c = readFileSync(join(dirs[0]!, "4701_invoices.sql"), "utf8");
    const d = readFileSync(join(dirs[1]!, "4701_invoices.sql"), "utf8");
    expect(c).toBe(d);
    const permissions = readFileSync(join(platformRoot, "apps", "web", "src", "lib", "security-permissions.ts"), "utf8");
    for (const permission of ["billing.company.manage", "invoices.manage", "invoices.void", "invoices.refund", "invoices.export"]) {
      expect(permissions).toContain(permission);
    }
  });
});
