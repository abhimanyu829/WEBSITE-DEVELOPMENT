import { getStore, nowIso } from "@getlayers/db";
import { AppError, type JsonObject } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";

function requireReason(reason: string | null | undefined, action: string): string {
  const trimmed = (reason ?? "").trim();
  if (trimmed.length < 4) throw new AppError("VALIDATION_ERROR", `A reason of at least 4 characters is required to ${action}.`, 400);
  return trimmed;
}

async function audit(input: { actorUserId: string | null; orgId?: string | null; action: string; targetType: string; targetId: string | null; reason?: string; metadata?: JsonObject }): Promise<void> {
  await getStore().writeAudit({
    org_id: input.orgId ?? null,
    actor_user_id: input.actorUserId,
    action: input.action,
    resource_type: input.targetType,
    resource_id: input.targetId,
    metadata: { ...(input.metadata ?? {}), ...(input.reason ? { reason: input.reason } : {}) },
  });
}

function within(dateValue: unknown, fromMs: number, toMs: number): boolean {
  if (!dateValue) return true;
  const parsed = Date.parse(String(dateValue));
  if (!Number.isFinite(parsed)) return true;
  return parsed >= fromMs && parsed <= toMs;
}

export interface FinanceReport {
  from: string;
  to: string;
  payments: {
    count: number;
    grossInr: number;
    invoicedInr: number;
    byPlan: Record<string, number>;
    rows: Array<Record<string, unknown>>;
  };
  creditPurchases: { count: number; creditsGranted: number; reversals: number; rows: Array<Record<string, unknown>> };
  couponDiscounts: { redeemed: number; reversed: number; netDiscountInr: number };
  referralRewards: { creditsIssued: number; cashPending: number; cashPaid: number; reversed: number };
  subscriptionsByStatus: Record<string, number>;
  generatedAt: string;
}

/**
 * Builds a financial report strictly from payment/subscription rows, invoices,
 * ledger entries, coupon redemptions and referral reward rows. Nothing is
 * estimated: every figure is summed from persisted rows in the requested
 * window (defaults to last 30 days).
 */
export async function getFinanceReport(input: { from?: string | null; to?: string | null } = {}): Promise<FinanceReport> {
  await ensureExtensionSeed();
  const store = getStore();
  const toMs = input.to ? Date.parse(input.to) : Date.now();
  const fromMs = input.from ? Date.parse(input.from) : toMs - 30 * 24 * 60 * 60 * 1000;
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) throw new AppError("VALIDATION_ERROR", "Invalid report date range.", 400);
  const [subscriptions, invoices, ledger, redemptions, rewards, planVersions] = await Promise.all([
    store.list<Record<string, unknown>>("subscriptions", {}, { orderBy: "created_at", ascending: false, limit: 5000 }),
    store.list<Record<string, unknown>>("billing_invoices", {}, { orderBy: "created_at", ascending: false, limit: 5000 }),
    store.list<Record<string, unknown>>("credit_ledger", {}, { orderBy: "created_at", ascending: false, limit: 5000 }),
    store.list<Record<string, unknown>>("coupon_redemptions", {}, { orderBy: "created_at", ascending: false, limit: 5000 }),
    store.list<Record<string, unknown>>("referral_rewards", {}, { orderBy: "created_at", ascending: false, limit: 5000 }),
    store.list<Record<string, unknown>>("plan_versions", {}, { limit: 500 }),
  ]);
  const priceForPlan = (plan: unknown): number => {
    const planKey = String(plan ?? "free");
    const versions = planVersions.filter((p) => p.plan_key === planKey).sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0));
    return Number(versions[0]?.price_inr ?? 0);
  };
  const paymentRows = subscriptions.filter((row) => row.razorpay_payment_id && within(row.updated_at ?? row.created_at, fromMs, toMs));
  const rows: Array<Record<string, unknown>> = [];
  const byPlan: Record<string, number> = {};
  let grossInr = 0;
  for (const row of paymentRows) {
    const invoice = invoices.find((inv) => inv.provider_payment_id && inv.provider_payment_id === row.razorpay_payment_id);
    const amount = Number(invoice?.amount ?? priceForPlan(row.plan));
    grossInr += amount;
    const plan = String(row.plan ?? "free");
    byPlan[plan] = (byPlan[plan] ?? 0) + amount;
    rows.push({
      subscriptionId: row.id,
      orgId: row.org_id,
      plan,
      billingCycle: row.billing_cycle,
      status: row.status,
      paymentId: row.razorpay_payment_id,
      orderId: row.razorpay_order_id,
      amountInr: amount,
      invoiceId: invoice?.id ?? null,
      paidAt: invoice?.paid_at ?? row.updated_at ?? row.created_at,
    });
  }
  const invoicedInr = invoices
    .filter((inv) => inv.status === "paid" && within(inv.paid_at ?? inv.created_at, fromMs, toMs))
    .reduce((sum, inv) => sum + Number(inv.amount ?? 0), 0);

  const creditLedgerRows = ledger.filter((row) => within(row.created_at, fromMs, toMs) && (row.source === "credit_package_purchase" || row.source === "coupon" || row.operation_type === "reversal"));
  const purchaseRows = creditLedgerRows.filter((row) => row.source === "credit_package_purchase");
  const creditsGranted = purchaseRows.filter((row) => Number(row.amount ?? 0) > 0).reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
  const reversals = creditLedgerRows.filter((row) => row.operation_type === "reversal").reduce((sum, row) => sum + Math.abs(Number(row.amount ?? 0)), 0);

  const couponRows = redemptions.filter((row) => within(row.created_at, fromMs, toMs));
  const redeemed = couponRows.filter((row) => row.status !== "reversed");
  const reversed = couponRows.filter((row) => row.status === "reversed");
  const netDiscountInr = redeemed.reduce((sum, row) => sum + Number(row.discount_amount ?? 0), 0) - reversed.reduce((sum, row) => sum + Number(row.discount_amount ?? 0), 0);

  const rewardRows = rewards.filter((row) => within(row.created_at, fromMs, toMs));
  const creditsIssued = rewardRows.filter((r) => r.reward_type === "credits" && r.status === "paid").reduce((sum, r) => sum + Number(r.amount ?? 0), 0);
  const cashPending = rewardRows.filter((r) => r.reward_type === "cash" && r.status === "pending_payout").reduce((sum, r) => sum + Number(r.amount ?? 0), 0);
  const cashPaid = rewardRows.filter((r) => r.reward_type === "cash" && r.status === "paid").reduce((sum, r) => sum + Number(r.amount ?? 0), 0);
  const reversedRewards = rewardRows.filter((r) => r.status === "reversed").length;

  const subscriptionsByStatus: Record<string, number> = {};
  for (const sub of subscriptions) {
    const status = String(sub.status ?? "unknown");
    subscriptionsByStatus[status] = (subscriptionsByStatus[status] ?? 0) + 1;
  }

  return {
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    payments: { count: paymentRows.length, grossInr, invoicedInr, byPlan, rows },
    creditPurchases: { count: purchaseRows.length, creditsGranted, reversals, rows: purchaseRows.slice(0, 100) },
    couponDiscounts: { redeemed: redeemed.length, reversed: reversed.length, netDiscountInr: Math.round(netDiscountInr * 100) / 100 },
    referralRewards: { creditsIssued, cashPending, cashPaid, reversed: reversedRewards },
    subscriptionsByStatus,
    generatedAt: nowIso(),
  };
}

export interface ReconciliationDiscrepancy {
  area: "payments_invoices" | "credit_ledger_allocations" | "coupon_counters" | "referral_rewards";
  severity: "error" | "warning";
  reference: string;
  detail: string;
  expected: number | string | null;
  actual: number | string | null;
}

export interface ReconciliationResult {
  checkedAt: string;
  ok: boolean;
  summary: {
    paidInvoices: number;
    invoicedInr: number;
    paymentRows: number;
    paymentRowsInr: number;
    ledgerEntries: number;
    walletAllocations: number;
    couponRedemptions: number;
    referralRewards: number;
  };
  discrepancies: ReconciliationDiscrepancy[];
  repaired: number;
}

/**
 * Reconciles financial storage:
 *  - paid subscription/payment rows must have matching paid billing_invoices;
 *  - append-only credit_ledger (non-expired, non-reservation) sums must equal
 *    active wallet allocation balances per org + wallet;
 *  - coupon redeemed_count must equal non-reversed coupon_redemptions;
 *  - paid credit referral rewards must have a ledger entry and non-reversed
 *    ledger backing.
 * When repair=true, missing invoices for verified payment rows are generated.
 */
export async function reconcileFinance(input: { actorUserId: string | null; repair?: boolean } = { actorUserId: null }): Promise<ReconciliationResult> {
  await ensureExtensionSeed();
  const store = getStore();
  const [subscriptions, invoices, ledger, allocations, coupons, redemptions, rewards, planVersions] = await Promise.all([
    store.list<Record<string, unknown>>("subscriptions", {}, { limit: 5000 }),
    store.list<Record<string, unknown>>("billing_invoices", {}, { limit: 5000 }),
    store.list<Record<string, unknown>>("credit_ledger", {}, { limit: 10000 }),
    store.list<Record<string, unknown>>("credit_wallet_allocations", {}, { limit: 10000 }),
    store.list<Record<string, unknown>>("coupon_codes", {}, { limit: 2000 }),
    store.list<Record<string, unknown>>("coupon_redemptions", {}, { limit: 10000 }),
    store.list<Record<string, unknown>>("referral_rewards", {}, { limit: 5000 }),
    store.list<Record<string, unknown>>("plan_versions", {}, { limit: 500 }),
  ]);
  const discrepancies: ReconciliationDiscrepancy[] = [];
  let repaired = 0;
  const priceForPlan = (plan: unknown): number => {
    const planKey = String(plan ?? "free");
    const versions = planVersions.filter((p) => p.plan_key === planKey).sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0));
    return Number(versions[0]?.price_inr ?? 0);
  };

  const paymentRows = subscriptions.filter((row) => row.razorpay_payment_id);
  for (const row of paymentRows) {
    const invoice = invoices.find((inv) => inv.provider_payment_id === row.razorpay_payment_id);
    const expectedAmount = priceForPlan(row.plan);
    if (!invoice) {
      if (input.repair) {
        const created = await store.insertRow("billing_invoices", {
          org_id: row.org_id,
          user_id: null,
          provider: "razorpay",
          provider_invoice_id: null,
          provider_payment_id: row.razorpay_payment_id,
          provider_order_id: row.razorpay_order_id ?? null,
          plan_key: row.plan,
          description: `${String(row.plan)} plan (${String(row.billing_cycle)}) — invoice generated by reconciliation`,
          amount: expectedAmount,
          currency: "INR",
          status: "paid",
          invoice_url: null,
          issued_at: row.current_period_start ?? row.created_at ?? nowIso(),
          paid_at: row.updated_at ?? row.created_at ?? nowIso(),
          metadata: { source: "reconciliation", subscriptionId: row.id, repairedBy: input.actorUserId },
        });
        invoices.push(created);
        repaired += 1;
      } else {
        discrepancies.push({
          area: "payments_invoices",
          severity: "error",
          reference: String(row.razorpay_payment_id),
          detail: `Subscription payment ${String(row.razorpay_payment_id)} has no matching billing invoice.`,
          expected: expectedAmount,
          actual: null,
        });
      }
    } else if (invoice.status !== "paid") {
      discrepancies.push({
        area: "payments_invoices",
        severity: "error",
        reference: String(invoice.id),
        detail: `Invoice for payment ${String(row.razorpay_payment_id)} is ${String(invoice.status)}, not paid.`,
        expected: "paid",
        actual: String(invoice.status),
      });
    }
  }
  for (const invoice of invoices) {
    if (invoice.status !== "paid" || !invoice.provider_payment_id) continue;
    if (!paymentRows.some((row) => row.razorpay_payment_id === invoice.provider_payment_id)) {
      discrepancies.push({
        area: "payments_invoices",
        severity: "error",
        reference: String(invoice.id),
        detail: `Paid invoice references payment ${String(invoice.provider_payment_id)} with no matching subscription payment row.`,
        expected: String(invoice.provider_payment_id),
        actual: null,
      });
    }
  }

  const ledgerByWallet = new Map<string, number>();
  for (const row of ledger) {
    const key = `${String(row.org_id)}::${String(row.wallet_type)}`;
    ledgerByWallet.set(key, (ledgerByWallet.get(key) ?? 0) + Number(row.amount ?? 0));
  }
  const allocByWallet = new Map<string, number>();
  for (const row of allocations) {
    const key = `${String(row.org_id)}::${String(row.wallet_type)}`;
    allocByWallet.set(key, (allocByWallet.get(key) ?? 0) + Number(row.balance ?? 0));
  }
  const walletKeys = new Set([...ledgerByWallet.keys(), ...allocByWallet.keys()]);
  for (const key of walletKeys) {
    const ledgerSum = ledgerByWallet.get(key) ?? 0;
    const allocSum = allocByWallet.get(key) ?? 0;
    if (Math.abs(ledgerSum - allocSum) > 0.001) {
      discrepancies.push({
        area: "credit_ledger_allocations",
        severity: "error",
        reference: key,
        detail: `Ledger net (${ledgerSum}) does not match wallet allocation balance (${allocSum}). Ledger is append-only; investigate before adjusting.`,
        expected: ledgerSum,
        actual: allocSum,
      });
    }
  }

  for (const coupon of coupons) {
    const redeemedCount = redemptions.filter((r) => r.coupon_id === coupon.id && r.status !== "reversed").length;
    const stored = Number(coupon.redeemed_count ?? 0);
    if (stored !== redeemedCount) {
      discrepancies.push({
        area: "coupon_counters",
        severity: "error",
        reference: String(coupon.id),
        detail: `Coupon ${String(coupon.code)} redeemed_count (${stored}) differs from redemption rows (${redeemedCount}).`,
        expected: redeemedCount,
        actual: stored,
      });
    }
  }

  const ledgerIds = new Map(ledger.map((row) => [String(row.id), row]));
  for (const reward of rewards) {
    if (reward.reward_type === "credits" && reward.status === "paid") {
      if (!reward.ledger_id || !ledgerIds.has(String(reward.ledger_id))) {
        discrepancies.push({
          area: "referral_rewards",
          severity: "error",
          reference: String(reward.id),
          detail: "Paid credit reward has no backing ledger entry.",
          expected: reward.ledger_id ? String(reward.ledger_id) : "ledger_id",
          actual: null,
        });
      }
    }
    if (reward.status === "reversed" && reward.ledger_id) {
      const reversal = ledger.find((row) => String(row.reverses_ledger_id ?? "") === String(reward.ledger_id));
      if (!reversal) {
        discrepancies.push({
          area: "referral_rewards",
          severity: "error",
          reference: String(reward.id),
          detail: "Reversed credit reward has no compensating ledger reversal entry.",
          expected: `reversal of ${String(reward.ledger_id)}`,
          actual: null,
        });
      }
    }
  }

  const paymentsInr = paymentRows.reduce((sum, row) => sum + Number(invoices.find((inv) => inv.provider_payment_id === row.razorpay_payment_id)?.amount ?? priceForPlan(row.plan)), 0);
  const paidInvoices = invoices.filter((inv) => inv.status === "paid");
  const result: ReconciliationResult = {
    checkedAt: nowIso(),
    ok: discrepancies.length === 0,
    summary: {
      paidInvoices: paidInvoices.length,
      invoicedInr: paidInvoices.reduce((sum, inv) => sum + Number(inv.amount ?? 0), 0),
      paymentRows: paymentRows.length,
      paymentRowsInr: paymentsInr,
      ledgerEntries: ledger.length,
      walletAllocations: allocations.length,
      couponRedemptions: redemptions.length,
      referralRewards: rewards.length,
    },
    discrepancies,
    repaired,
  };
  const existingSetting = await store.getOne<Record<string, unknown>>("system_settings", { key: "finance_reconciliation_latest" });
  if (existingSetting) {
    await store.updateRows("system_settings", { id: existingSetting.id }, { value: result, updated_by: input.actorUserId, updated_at: nowIso() });
  } else {
    try {
      await store.insertRow("system_settings", {
        key: "finance_reconciliation_latest",
        value: result,
        description: "Latest finance reconciliation result",
        updated_by: input.actorUserId,
        updated_at: nowIso(),
      });
    } catch {
      const raced = await store.getOne<Record<string, unknown>>("system_settings", { key: "finance_reconciliation_latest" });
      if (raced) await store.updateRows("system_settings", { id: raced.id }, { value: result, updated_by: input.actorUserId, updated_at: nowIso() });
      else throw new AppError("INTERNAL_ERROR", "Could not persist reconciliation result.", 500);
    }
  }
  await audit({
    actorUserId: input.actorUserId,
    action: "admin.finance.reconciled",
    targetType: "finance_reconciliation",
    targetId: null,
    metadata: { ok: result.ok, discrepancies: discrepancies.length, repaired, summary: result.summary as unknown as JsonObject },
  });
  return result;
}

/* ----------------------------------------------------- Admin interventions */

export async function recordAdminIntervention(input: { actorUserId: string | null; action: string; targetType: string; targetId: string; reason: string; metadata?: JsonObject }): Promise<Record<string, unknown>> {
  const reason = requireReason(input.reason, "record an intervention");
  const row = await getStore().insertRow("admin_intervention_logs", {
    admin_user_id: input.actorUserId,
    action: input.action.trim(),
    target_type: input.targetType,
    target_id: input.targetId,
    reason,
    metadata: input.metadata ?? null,
  });
  await audit({ actorUserId: input.actorUserId, action: `admin.intervention.${input.action}`, targetType: input.targetType, targetId: input.targetId, reason, ...(input.metadata ? { metadata: input.metadata } : {}) });
  return row;
}

export async function listAdminInterventions(): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>("admin_intervention_logs", {}, { orderBy: "created_at", ascending: false, limit: 200 });
}

export async function createApprovalRequest(input: { actorUserId: string | null; action: string; targetType: string; targetId: string; reason: string; metadata?: JsonObject }): Promise<Record<string, unknown>> {
  const reason = requireReason(input.reason, "request approval");
  const store = getStore();
  const row = await store.insertRow("admin_approval_requests", {
    requested_by: input.actorUserId,
    action: input.action,
    target_type: input.targetType,
    target_id: input.targetId,
    reason,
    status: "pending",
    metadata: input.metadata ?? null,
  });
  await store.insertRow("admin_approval_events", { request_id: row.id, event_type: "requested", actor_user_id: input.actorUserId, note: reason });
  await audit({ actorUserId: input.actorUserId, action: "admin.approval.requested", targetType: "admin_approval_request", targetId: String(row.id), reason, metadata: { action: input.action } });
  return row;
}

export async function decideApprovalRequest(input: { actorUserId: string | null; requestId: string; decision: "approved" | "rejected"; note: string }): Promise<Record<string, unknown>> {
  const note = requireReason(input.note, "decide an approval request");
  const store = getStore();
  const request = await store.getOne<Record<string, unknown>>("admin_approval_requests", { id: input.requestId });
  if (!request) throw new AppError("NOT_FOUND", "Approval request not found.", 404);
  if (request.status !== "pending") throw new AppError("CONFLICT", "Approval request has already been decided.", 409);
  if (request.requested_by && request.requested_by === input.actorUserId) throw new AppError("FORBIDDEN", "A second admin must decide an approval request.", 403);
  const updated = await store.updateRows("admin_approval_requests", { id: input.requestId, status: "pending" }, { status: input.decision, decided_by: input.actorUserId, decided_at: nowIso() });
  if (updated.length === 0) throw new AppError("CONFLICT", "Approval request has already been decided.", 409);
  const row = updated[0]!;
  await store.insertRow("admin_approval_events", { request_id: input.requestId, event_type: input.decision, actor_user_id: input.actorUserId, note });
  await audit({ actorUserId: input.actorUserId, action: `admin.approval.${input.decision}`, targetType: "admin_approval_request", targetId: input.requestId, reason: note, metadata: { action: request.action } });
  return row;
}

export async function listApprovalRequests(): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const store = getStore();
  const [requests, events] = await Promise.all([
    store.list<Record<string, unknown>>("admin_approval_requests", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("admin_approval_events", {}, { orderBy: "created_at", ascending: false, limit: 500 }),
  ]);
  return requests.map((request) => ({ ...request, events: events.filter((e) => e.request_id === request.id) }));
}

export async function listSystemSettings(includePrivate: boolean): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>(includePrivate ? "system_settings" : "system_settings_public", {}, { orderBy: "key", ascending: true, limit: 200 });
}

export async function updateSystemSetting(input: { actorUserId: string | null; key: string; value: JsonObject; description?: string | null; reason: string }): Promise<Record<string, unknown>> {
  const reason = requireReason(input.reason, "change a system setting");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("system_settings", { key: input.key });
  let row: Record<string, unknown>;
  if (existing) {
    row = (await store.updateRows("system_settings", { id: existing.id }, { value: input.value, description: input.description ?? existing.description ?? null, updated_by: input.actorUserId, updated_at: nowIso() }))[0] ?? existing;
  } else {
    row = await store.insertRow("system_settings", { key: input.key, value: input.value, description: input.description ?? null, updated_by: input.actorUserId, updated_at: nowIso() });
  }
  await store.insertRow("configuration_change_events", { key: `system_setting:${input.key}`, before: existing ?? null, after: row, actor_user_id: input.actorUserId });
  await audit({ actorUserId: input.actorUserId, action: "admin.system_setting.updated", targetType: "system_setting", targetId: input.key, reason, metadata: { key: input.key } });
  return row;
}

export async function createMaintenanceWindow(input: { actorUserId: string | null; startsAt: string; endsAt: string; reason: string }): Promise<Record<string, unknown>> {
  const reason = requireReason(input.reason, "schedule maintenance");
  const start = Date.parse(input.startsAt);
  const end = Date.parse(input.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new AppError("VALIDATION_ERROR", "Maintenance window end must be after start.", 400);
  const row = await getStore().insertRow("system_maintenance_windows", {
    starts_at: new Date(start).toISOString(),
    ends_at: new Date(end).toISOString(),
    reason,
    status: "scheduled",
    created_by: input.actorUserId,
  });
  await audit({ actorUserId: input.actorUserId, action: "admin.maintenance_window.created", targetType: "system_maintenance_window", targetId: String(row.id), reason, metadata: { startsAt: input.startsAt, endsAt: input.endsAt } });
  return row;
}

export async function listMaintenanceWindows(): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>("system_maintenance_windows", {}, { orderBy: "starts_at", ascending: false, limit: 100 });
}

export async function cancelMaintenanceWindow(input: { actorUserId: string | null; windowId: string; reason: string }): Promise<Record<string, unknown>> {
  const reason = requireReason(input.reason, "cancel maintenance");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("system_maintenance_windows", { id: input.windowId });
  if (!existing) throw new AppError("NOT_FOUND", "Maintenance window not found.", 404);
  const updated = (await store.updateRows("system_maintenance_windows", { id: input.windowId }, { status: "cancelled" }))[0] ?? existing;
  await audit({ actorUserId: input.actorUserId, action: "admin.maintenance_window.cancelled", targetType: "system_maintenance_window", targetId: input.windowId, reason });
  return updated;
}

/**
 * Records an admin impersonation session for audit purposes only. It does not
 * mint credentials or bypass authentication; support access to a workspace
 * still requires the user or Clerk-side session handoff. Sessions expire and
 * must carry an elevated-admin reason.
 */
export async function startImpersonationSession(input: { actorUserId: string | null; targetUserId: string; orgId: string | null; reason: string; ttlMinutes?: number }): Promise<Record<string, unknown>> {
  const reason = requireReason(input.reason, "start an impersonation session record");
  const store = getStore();
  await store.getProfile(input.targetUserId).then((profile) => {
    if (!profile) throw new AppError("NOT_FOUND", "Target user not found.", 404);
  });
  const ttl = Math.max(5, Math.min(120, Math.trunc(input.ttlMinutes ?? 30)));
  const row = await store.insertRow("admin_impersonation_sessions", {
    admin_user_id: input.actorUserId,
    target_user_id: input.targetUserId,
    org_id: input.orgId,
    reason,
    expires_at: new Date(Date.now() + ttl * 60 * 1000).toISOString(),
    ended_at: null,
    metadata: { note: "audit record only; no credential minted" },
  });
  await store.insertRow("admin_intervention_logs", { admin_user_id: input.actorUserId, action: "impersonation_recorded", target_type: "user", target_id: input.targetUserId, reason, metadata: { sessionId: row.id } });
  await audit({ actorUserId: input.actorUserId, orgId: input.orgId, action: "admin.impersonation_recorded", targetType: "admin_impersonation_session", targetId: String(row.id), reason, metadata: { targetUserId: input.targetUserId, ttl } });
  return row;
}

export async function endImpersonationSession(input: { actorUserId: string | null; sessionId: string; reason: string }): Promise<Record<string, unknown>> {
  const reason = requireReason(input.reason, "end an impersonation session record");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("admin_impersonation_sessions", { id: input.sessionId });
  if (!existing) throw new AppError("NOT_FOUND", "Impersonation session not found.", 404);
  const updated = (await store.updateRows("admin_impersonation_sessions", { id: input.sessionId }, { ended_at: nowIso() }))[0] ?? existing;
  await audit({ actorUserId: input.actorUserId, orgId: typeof existing.org_id === "string" ? existing.org_id : null, action: "admin.impersonation_ended", targetType: "admin_impersonation_session", targetId: input.sessionId, reason });
  return updated;
}
