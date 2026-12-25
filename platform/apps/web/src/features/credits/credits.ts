import { getStore } from "@getlayers/db";
import { AppError, type JsonObject } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";

export type WalletType = "plan_credits" | "purchased_credits" | "promotional_credits";

export interface WalletSummary {
  walletType: WalletType;
  balance: number;
  reserved: number;
  available: number;
}

export interface CreditBalanceSummary {
  total: number;
  reserved: number;
  available: number;
  wallets: WalletSummary[];
}

interface RpcResult {
  ok?: boolean;
  code?: string;
  idempotent?: boolean;
  reservation_id?: string;
  ledger_id?: string;
  allocation_id?: string;
  amount?: number;
  available?: number;
  already?: string;
  status?: string;
}

function normalizeWallet(value: unknown): WalletType {
  return value === "plan_credits" || value === "purchased_credits" || value === "promotional_credits" ? value : "promotional_credits";
}

function isExpired(row: Record<string, unknown>, now: number): boolean {
  if (!row.expires_at) return false;
  const expires = Date.parse(String(row.expires_at));
  return Number.isFinite(expires) && expires <= now;
}

/** Wallet balances are derived from allocations that back the append-only ledger. */
export async function getCreditBalance(orgId: string, userId: string | null): Promise<CreditBalanceSummary> {
  await ensureExtensionSeed();
  const store = getStore();
  const allocations = await store.list<Record<string, unknown>>("credit_wallet_allocations", { org_id: orgId }, {});
  const now = Date.now();
  const byWallet = new Map<WalletType, WalletSummary>();
  for (const wallet of ["plan_credits", "purchased_credits", "promotional_credits"] as WalletType[]) {
    byWallet.set(wallet, { walletType: wallet, balance: 0, reserved: 0, available: 0 });
  }
  for (const row of allocations) {
    if (userId && row.user_id && row.user_id !== userId) continue;
    if (isExpired(row, now)) continue;
    const walletType = normalizeWallet(row.wallet_type);
    const target = byWallet.get(walletType)!;
    const balance = Math.max(Number(row.balance ?? 0), 0);
    const reserved = Math.min(Math.max(Number(row.reserved ?? 0), 0), balance);
    target.balance += balance;
    target.reserved += reserved;
    target.available += Math.max(balance - reserved, 0);
  }
  const wallets = Array.from(byWallet.values());
  return {
    total: wallets.reduce((sum, w) => sum + w.balance, 0),
    reserved: wallets.reduce((sum, w) => sum + w.reserved, 0),
    available: wallets.reduce((sum, w) => sum + w.available, 0),
    wallets,
  };
}

export async function listCreditLedger(orgId: string, options: { limit?: number } = {}): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>("credit_ledger", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: options.limit ?? 100 });
}

export async function listWalletAllocations(orgId: string): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>("credit_wallet_allocations", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 });
}

export interface GrantCreditsInput {
  orgId: string;
  userId: string | null;
  amount: number;
  source: string;
  walletType: WalletType;
  operationType: string;
  operationId?: string | null;
  expiresAt?: string | null;
  metadata?: JsonObject | null;
  createdBy?: string | null;
}

/** Grants credits atomically (ledger entry + wallet allocation) and is idempotent on operation id. */
export async function grantCredits(input: GrantCreditsInput): Promise<{ ledgerId: string; idempotent: boolean }> {
  await ensureExtensionSeed();
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new AppError("VALIDATION_ERROR", "Credit amount must be a positive integer.", 400);
  const result = await getStore().rpc<RpcResult>("grant_credits_atomic", {
    p_org_id: input.orgId,
    p_user_id: input.userId,
    p_amount: input.amount,
    p_source: input.source,
    p_wallet_type: input.walletType,
    p_operation_type: input.operationType,
    p_operation_id: input.operationId ?? null,
    p_expires_at: input.expiresAt ?? null,
    p_metadata: input.metadata ?? null,
    p_created_by: input.createdBy ?? null,
  });
  if (!result?.ok || !result.ledger_id) {
    throw new AppError("PROVIDER_ERROR", `Credit grant failed${result?.code ? `: ${result.code}` : ""}.`, 500);
  }
  return { ledgerId: String(result.ledger_id), idempotent: Boolean(result.idempotent) };
}

/**
 * Grants the monthly plan credit allowance once per org/user/month. Existing
 * workspaces are seeded lazily so local/demo and upgraded Supabase installs
 * both get the plan's credit allotment without a destructive migration.
 */
export async function ensurePlanCreditGrant(orgId: string, userId: string): Promise<{ granted: number; ledgerId: string | null }> {
  await ensureExtensionSeed();
  const store = getStore();
  const org = await store.requireOrg(orgId);
  const now = new Date();
  const periodKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const operationId = `plan_grant:${orgId}:${userId}:${periodKey}`;
  const existing = await store.getOne<Record<string, unknown>>("credit_ledger", { org_id: orgId, operation_type: "plan_grant", operation_id: operationId });
  if (existing) return { granted: 0, ledgerId: String(existing.id) };
  const versions = await store.list<Record<string, unknown>>("plan_versions", { plan_key: org.plan, active: true }, { orderBy: "version", ascending: false, limit: 1 });
  const limits = (versions[0]?.limits ?? {}) as Record<string, unknown>;
  const credits = Math.max(Math.trunc(Number(limits.credits ?? 0)), 0);
  if (credits <= 0) return { granted: 0, ledgerId: null };
  const granted = await grantCredits({
    orgId,
    userId,
    amount: credits,
    source: "plan_grant",
    walletType: "plan_credits",
    operationType: "plan_grant",
    operationId,
    metadata: { plan: org.plan, period: periodKey },
  });
  return { granted: credits, ledgerId: granted.ledgerId };
}

/** Charges 1 credit for an AI edit (idempotent on the operation id) after ensuring the monthly plan grant exists. */
export async function chargeAiEditCredits(input: { orgId: string; userId: string; operationId: string }): Promise<{ charged: boolean; ledgerId: string | null }> {
  await ensurePlanCreditGrant(input.orgId, input.userId);
  try {
    const spent = await softSpend({ orgId: input.orgId, userId: input.userId, amount: 1, operationType: "ai_edit", operationId: `ai_edit:${input.operationId}` });
    return { charged: spent.spent, ledgerId: null };
  } catch (error) {
    if (error instanceof AppError && error.code === "CREDITS_INSUFFICIENT") return { charged: false, ledgerId: null };
    throw error;
  }
}

/**
 * Soft spend helper used by product flows: if the wallet has enough credits it
 * reserves/commits atomically; if not, the caller decides whether to block.
 * Callers that must enforce credit spend use spendCredits() instead.
 */
export async function softSpend(input: { orgId: string; userId: string; amount: number; operationType: string; operationId: string }): Promise<{ spent: boolean; reservationId: string | null }> {
  const balance = await getCreditBalance(input.orgId, input.userId);
  if (balance.available < input.amount) return { spent: false, reservationId: null };
  const reservation = await reserveCredits(input);
  await commitCreditReservation(input.orgId, input.userId, reservation.reservationId);
  return { spent: true, reservationId: reservation.reservationId };
}

export async function reserveCredits(input: {
  orgId: string;
  userId: string;
  amount: number;
  operationType: string;
  operationId: string;
  walletType?: WalletType | null;
}): Promise<{ reservationId: string; amount: number; idempotent: boolean }> {
  await ensureExtensionSeed();
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new AppError("VALIDATION_ERROR", "Credit amount must be a positive integer.", 400);
  const result = await getStore().rpc<RpcResult>("reserve_credits_atomic", {
    p_org_id: input.orgId,
    p_user_id: input.userId,
    p_amount: input.amount,
    p_operation_type: input.operationType,
    p_operation_id: input.operationId,
    p_wallet_type: input.walletType ?? null,
  });
  if (!result?.ok) {
    if (result?.code === "CREDITS_INSUFFICIENT") {
      throw new AppError("CREDITS_INSUFFICIENT", `Not enough credits available. Needed ${input.amount}, available ${result.available ?? 0}.`, 402, { required: input.amount, available: result.available ?? 0 });
    }
    throw new AppError("VALIDATION_ERROR", "Credit reservation was rejected.", 400);
  }
  return { reservationId: String(result.reservation_id), amount: Number(result.amount ?? input.amount), idempotent: Boolean(result.idempotent) };
}

export async function commitCreditReservation(orgId: string, userId: string, reservationId: string): Promise<void> {
  const result = await getStore().rpc<RpcResult>("commit_credit_reservation", { p_org_id: orgId, p_user_id: userId, p_reservation_id: reservationId });
  if (!result?.ok) throw new AppError("NOT_FOUND", "Credit reservation not found.", 404);
}

export async function releaseCreditReservation(orgId: string, userId: string, reservationId: string): Promise<void> {
  const result = await getStore().rpc<RpcResult>("release_credit_reservation", { p_org_id: orgId, p_user_id: userId, p_reservation_id: reservationId });
  if (!result?.ok) throw new AppError("NOT_FOUND", "Credit reservation not found.", 404);
}

/** Reserve -> execute -> commit, releasing the hold if the operation throws. */
export async function withCreditReservation<T>(input: {
  orgId: string;
  userId: string;
  amount: number;
  operationType: string;
  operationId: string;
  walletType?: WalletType | null;
}, operation: (reservationId: string) => Promise<T>): Promise<T> {
  const reservation = await reserveCredits(input);
  try {
    const result = await operation(reservation.reservationId);
    await commitCreditReservation(input.orgId, input.userId, reservation.reservationId);
    return result;
  } catch (error) {
    await releaseCreditReservation(input.orgId, input.userId, reservation.reservationId).catch(() => undefined);
    throw error;
  }
}

/** Direct spend of credits for an operation, idempotent on operationId. */
export async function spendCredits(input: {
  orgId: string;
  userId: string;
  amount: number;
  operationType: string;
  operationId: string;
  walletType?: WalletType | null;
}): Promise<{ reservationId: string; amount: number }> {
  const reservation = await reserveCredits(input);
  await commitCreditReservation(input.orgId, input.userId, reservation.reservationId);
  return { reservationId: reservation.reservationId, amount: reservation.amount };
}

/** Reverses a ledger entry with a compensating entry; never mutates the original row. */
export async function reverseLedgerEntry(input: { orgId: string; ledgerId: string; reason: string; createdBy?: string | null }): Promise<{ reversalLedgerId: string; amount: number; idempotent: boolean }> {
  await ensureExtensionSeed();
  if (!input.reason.trim()) throw new AppError("VALIDATION_ERROR", "A reason is required for a reversal.", 400);
  const result = await getStore().rpc<RpcResult>("reverse_credits_atomic", {
    p_org_id: input.orgId,
    p_ledger_id: input.ledgerId,
    p_reason: input.reason.trim(),
    p_created_by: input.createdBy ?? null,
  });
  if (!result?.ok) throw new AppError("NOT_FOUND", "Ledger entry not found.", 404);
  return { reversalLedgerId: String(result.ledger_id), amount: Number(result.amount ?? 0), idempotent: Boolean(result.idempotent) };
}

/** Replaces a reservation's ledger view: expired holds are surfaced for cleanup. */
export async function listCreditReservations(orgId: string, limit = 100): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>("credit_reservations", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit });
}

export async function listCreditPackages(): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const rows = await getStore().list<Record<string, unknown>>("credit_packages", { active: true }, { orderBy: "credits", ascending: true, limit: 50 });
  return rows;
}

export async function getCreditPackage(id: string): Promise<Record<string, unknown> | null> {
  await ensureExtensionSeed();
  return getStore().getOne<Record<string, unknown>>("credit_packages", { id, active: true });
}

/** Records a paid credit package purchase (called only after verified payment). */
export async function fulfilCreditPackagePurchase(input: {
  orgId: string;
  userId: string | null;
  packageId: string;
  orderId: string;
  paymentId?: string | null;
}): Promise<{ ledgerId: string; credits: number; idempotent: boolean }> {
  const pkg = await getCreditPackage(input.packageId);
  if (!pkg) throw new AppError("NOT_FOUND", "Credit package not found.", 404);
  const credits = Math.trunc(Number(pkg.credits ?? 0) + Number(pkg.bonus_credits ?? 0));
  if (credits <= 0) throw new AppError("VALIDATION_ERROR", "Credit package has no credits.", 400);
  const result = await grantCredits({
    orgId: input.orgId,
    userId: input.userId,
    amount: credits,
    source: "credit_package_purchase",
    walletType: "purchased_credits",
    operationType: "purchase",
    operationId: `credit_package:${input.orderId}`,
    metadata: { packageId: input.packageId, orderId: input.orderId, paymentId: input.paymentId ?? null },
  });
  return { ledgerId: result.ledgerId, credits, idempotent: result.idempotent };
}
