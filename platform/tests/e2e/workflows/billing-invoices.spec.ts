import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { getBillingProfileForOrg, requestBillingEmailVerification, saveOrgBillingProfile, verifyOrgBillingEmail } from "@/features/billing/profile";
import { requireBillingProfileForPayment } from "@/features/billing/gate";
import {
  adminVoidInvoice,
  getInvoiceForDownload,
  getOrgInvoiceDetail,
  handlePaymentSuccessInvoice,
  readLocalInvoicePdfForRoute,
  reconcilePaidInvoices,
  retryPendingInvoiceDeliveries,
} from "@/features/billing/invoices";
import { getStore } from "@getlayers/db";

let fixture: RuntimeFixture;

beforeAll(async () => {
  fixture = await initRuntimeFixture("wf-billing-invoice-");
});

afterAll(() => {
  fixture.cleanup();
});

const PROFILE = {
  full_name: "Workflow Tester",
  billing_email: "workflow-billing@example.test",
  company_name: "Workflow Labs",
  gstin: "29ABCDE1234F1Z5",
  street: "100 Residency Road",
  city: "Bengaluru",
  state: "Karnataka",
  state_code: "29",
  postal_code: "560025",
  country: "IN",
  phone: "+919812345678",
};

describe("Workflow — Secure Billing Profile Gate + Invoice System", () => {
  it("blocks payment, verifies billing email, issues an idempotent GST invoice with signed PDF, and supports break-glass void", async () => {
    const orgId = await fixture.createOrg("pro");
    const auth = fixture.authFor(orgId, { plan: "pro" });

    // 1. Unprofiled workspace is blocked before payment with stable error + redirectTo.
    await expect(requireBillingProfileForPayment({ orgId, userId: auth.userId, entryPoint: "workflow_checkout" })).rejects.toMatchObject({
      code: "BILLING_PROFILE_MISSING",
      status: 403,
      details: { redirectTo: "/dashboard/billing-profile" },
    });
    const audits = await getStore().list<Record<string, unknown>>("audit_logs", { org_id: orgId, action: "payment_gate_denied" });
    expect(audits.length).toBeGreaterThanOrEqual(1);

    // 2. Save profile -> incomplete? no; unverified blocks.
    const saved = await saveOrgBillingProfile({ orgId, userId: auth.userId, payload: PROFILE });
    expect(saved.profile.complete).toBe(true);
    expect(saved.profile.verified).toBe(false);
    await expect(requireBillingProfileForPayment({ orgId, userId: auth.userId, entryPoint: "workflow_checkout" })).rejects.toMatchObject({
      code: "BILLING_EMAIL_UNVERIFIED",
      status: 403,
      details: { redirectTo: "/dashboard/billing-profile" },
    });

    // 3. Send + verify code (mock email delivery captures code; no code persisted or returned).
    let code = "";
    const sent = await requestBillingEmailVerification({
      orgId,
      userId: auth.userId,
      deliver: (payload) => {
        code = payload.code;
      },
    });
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    const stored = await getStore().getOne<Record<string, unknown>>("billing_email_verifications", { id: sent.verificationId });
    expect(stored?.code_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(code);
    await verifyOrgBillingEmail({ orgId, userId: auth.userId, code });
    expect((await getBillingProfileForOrg(orgId)).verified).toBe(true);

    // 4. Gate passes now.
    const gate = await requireBillingProfileForPayment({ orgId, userId: auth.userId, entryPoint: "workflow_checkout" });
    expect(gate.profile.verified).toBe(true);

    // 5. Payment success hook issues an invoice (idempotent, snapshots, PDF, email).
    const first = await handlePaymentSuccessInvoice({
      orgId,
      userId: auth.userId,
      paymentId: "pay_workflow_001",
      orderId: "order_workflow_001",
      paymentKind: "plan_order",
      amountInr: 2499,
      description: "Pro plan (monthly)",
    });
    expect(first?.created).toBe(true);
    const again = await handlePaymentSuccessInvoice({
      orgId,
      userId: auth.userId,
      paymentId: "pay_workflow_001",
      paymentKind: "plan_order",
      amountInr: 2499,
    });
    expect(again?.created).toBe(false);
    expect(again?.invoiceId).toBe(first?.invoiceId);

    const detail = await getOrgInvoiceDetail(orgId, first!.invoiceId);
    expect(detail).not.toBeNull();
    expect(detail!.invoice.buyer_name).toBe("Workflow Labs");
    expect(Number(detail!.invoice.total_amount)).toBe(2499);
    expect(detail!.invoice.pdf_status).toBe("generated");
    expect(detail!.lineItems).toHaveLength(1);
    expect(detail!.events.map((event) => event.event_type)).toEqual(expect.arrayContaining(["issued", "pdf_generated", "email_sent"]));

    // 6. Signed URL expires in 15 minutes; PDF bytes require a valid token.
    const download = await getInvoiceForDownload(orgId, first!.invoiceId);
    expect(download.expiresInSeconds).toBe(900);
    const token = new URL(download.url).searchParams.get("token")!;
    const expires = new URL(download.url).searchParams.get("expires")!;
    const pdf = await readLocalInvoicePdfForRoute({ orgId, invoiceId: first!.invoiceId, token, expires });
    expect(Buffer.from(pdf.bytes.subarray(0, 8)).toString("latin1")).toContain("%PDF-1.");
    expect(Buffer.from(pdf.bytes).toString("latin1")).toContain(detail!.invoice.invoice_number);
    await expect(readLocalInvoicePdfForRoute({ orgId, invoiceId: first!.invoiceId, token, expires: "1" })).rejects.toMatchObject({ status: 403 });

    // 7. Break-glass void with MFA + dual approval + reason + audit.
    const bg = await getStore().insertRow("security_break_glass_requests", {
      org_id: orgId,
      admin_user_id: "admin-workflow-1",
      permission: "invoices.void",
      target_type: "invoice",
      target_id: first!.invoiceId,
      justification: "workflow duplicate payment",
      mfa_verified: true,
      status: "approved",
      second_approver_id: "admin-workflow-2",
      approved_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      used_at: null,
      metadata: { dualApprovalRequired: true },
    });
    await expect(
      adminVoidInvoice({ invoiceId: first!.invoiceId, actorUserId: "admin-workflow-1", reason: "Duplicate", breakGlassRequestId: "missing" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const voided = await adminVoidInvoice({
      invoiceId: first!.invoiceId,
      actorUserId: "admin-workflow-1",
      reason: "Duplicate payment confirmed",
      breakGlassRequestId: String(bg.id),
    });
    expect(voided.status).toBe("void");
    expect(await getStore().list("audit_logs", { org_id: orgId, action: "admin.invoice.voided" })).toHaveLength(1);

    // 8. Retry/reconcile workers are idempotent over an already clean ledger.
    const reconcile = await reconcilePaidInvoices();
    expect(reconcile.generated).toBe(0);
    const retry = await retryPendingInvoiceDeliveries();
    expect(retry.processed).toBe(0);
  });
});
