import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { readEnv } from "@getlayers/shared/env";
import { BaseStore, nowIso } from "./base-store";
import { stripUndefined, matchesFilter, type AnyRow, type Filter } from "./primitives";
import { buildSeedData } from "./seed";

interface StoreFile {
  version: number;
  seeded_at: string;
  tables: Record<string, AnyRow[]>;
}

const NO_ID_TABLES = new Set(["organization_members", "entitlements", "feature_flags", "webhook_events"]);
const NO_CREATED_AT_TABLES = new Set(["organization_members", "entitlements", "feature_flags", "webhook_events"]);

function dataFilePath(): string {
  const configured = readEnv("LOCAL_DATA_FILE");
  if (configured) return isAbsolute(configured) ? configured : resolve(process.cwd(), configured);
  return join(process.cwd(), ".data", "getlayers-store.json");
}

/**
 * File-backed local adapter used for zero-config development and demos.
 * It is intentionally disabled in production unless explicitly allowed.
 */
export class LocalStore extends BaseStore {
  readonly backend = "local" as const;
  private readonly file: string;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(file = dataFilePath()) {
    super();
    this.file = file;
  }

  async init(): Promise<void> {
    await this.readData();
  }

  /** Serializes read-modify-write cycles in-process so concurrent requests cannot spend the same credits or coupon slot. */
  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async readData(): Promise<StoreFile> {
    try {
      const raw = await readFile(this.file, "utf8");
      const parsed = JSON.parse(raw) as StoreFile;
      if (!parsed || typeof parsed !== "object" || !parsed.tables) throw new Error("Invalid local store file");
      return parsed;
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        const seeded: StoreFile = { version: 1, seeded_at: nowIso(), tables: buildSeedData() };
        await this.writeData(seeded);
        return seeded;
      }
      throw error;
    }
  }

  private async writeData(data: StoreFile): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify(data, null, 2), "utf8");
  }

  private prepareRow(table: string, input: AnyRow): AnyRow {
    const row = stripUndefined(input);
    if (!NO_ID_TABLES.has(table) && !row.id) row.id = randomUUID();
    if (!NO_CREATED_AT_TABLES.has(table) && !row.created_at) row.created_at = nowIso();
    return row;
  }

  async select(table: string, filter: Filter): Promise<AnyRow[]> {
    return this.withLock(async () => {
      const data = await this.readData();
      const rows = data.tables[table] ?? [];
      return structuredClone(rows.filter((row) => matchesFilter(row, filter)));
    });
  }

  async insertRow(table: string, row: AnyRow): Promise<AnyRow> {
    return this.withLock(async () => {
      const data = await this.readData();
      const prepared = this.prepareRow(table, row);
      data.tables[table] = data.tables[table] ?? [];
      data.tables[table]!.push(prepared);
      await this.writeData(data);
      return structuredClone(prepared);
    });
  }

  async updateRows(table: string, filter: Filter, patch: AnyRow): Promise<AnyRow[]> {
    return this.withLock(async () => {
      const data = await this.readData();
      const rows = data.tables[table] ?? [];
      const cleanPatch = stripUndefined(patch);
      const updated: AnyRow[] = [];
      data.tables[table] = rows.map((row) => {
        if (!matchesFilter(row, filter)) return row;
        const next = { ...row, ...cleanPatch };
        updated.push(next);
        return next;
      });
      if (updated.length > 0) await this.writeData(data);
      return structuredClone(updated);
    });
  }

  async deleteRows(table: string, filter: Filter): Promise<number> {
    return this.withLock(async () => {
      const data = await this.readData();
      const rows = data.tables[table] ?? [];
      const kept = rows.filter((row) => !matchesFilter(row, filter));
      const deleted = rows.length - kept.length;
      if (deleted > 0) {
        data.tables[table] = kept;
        await this.writeData(data);
      }
      return deleted;
    });
  }

  /**
   * Local implementations of the atomic Postgres RPCs. Every operation runs
   * under the same in-process lock as file writes, so two concurrent credit
   * spends or coupon redemptions are serialized exactly like row locks in
   * Postgres. Shapes match the SQL functions in migrations 1503/1602.
   */
  override async rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> {
    return this.withLock(async () => {
      const data = await this.readData();
      const result = this.applyAtomicRpc(data, fn, args);
      await this.writeData(data);
      return result as T;
    });
  }

  private applyAtomicRpc(data: StoreFile, fn: string, args: Record<string, unknown>): Record<string, unknown> {
    const now = nowIso();
    const table = (name: string): AnyRow[] => {
      data.tables[name] = data.tables[name] ?? [];
      return data.tables[name]!;
    };
    const str = (key: string): string => {
      const value = args[key];
      return value === null || value === undefined ? "" : String(value);
    };
    const strOrNull = (key: string): string | null => {
      const value = args[key];
      return value === null || value === undefined || value === "" ? null : String(value);
    };

    if (fn === "reserve_credits_atomic") {
      const orgId = str("p_org_id");
      const userId = str("p_user_id");
      const amount = Number(args.p_amount);
      const operationType = str("p_operation_type");
      const operationId = str("p_operation_id");
      const walletType = strOrNull("p_wallet_type");
      if (!Number.isFinite(amount) || amount <= 0) return { ok: false, code: "VALIDATION_ERROR" };
      const reservations = table("credit_reservations");
      const existing = reservations.find((row) => row.org_id === orgId && row.operation_id === operationId && row.status === "reserved");
      if (existing) return { ok: true, idempotent: true, reservation_id: existing.id, amount: existing.amount };
      const allocations = table("credit_wallet_allocations")
        .filter((row) => row.org_id === orgId && row.user_id === userId && (walletType === null || row.wallet_type === walletType) && (!row.expires_at || String(row.expires_at) > now))
        .sort((a, b) => {
          const ea = a.expires_at ? String(a.expires_at) : "9999";
          const eb = b.expires_at ? String(b.expires_at) : "9999";
          if (ea !== eb) return ea < eb ? -1 : 1;
          return String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""));
        });
      const available = allocations.reduce((sum, row) => sum + Math.max(Number(row.balance ?? 0) - Number(row.reserved ?? 0), 0), 0);
      if (available < amount) return { ok: false, code: "CREDITS_INSUFFICIENT", available };
      let remaining = amount;
      const splits: Array<{ allocation_id: string; amount: number }> = [];
      for (const alloc of allocations) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, Math.max(Number(alloc.balance ?? 0) - Number(alloc.reserved ?? 0), 0));
        if (take <= 0) continue;
        alloc.reserved = Number(alloc.reserved ?? 0) + take;
        alloc.updated_at = now;
        splits.push({ allocation_id: String(alloc.id), amount: take });
        remaining -= take;
      }
      if (remaining > 0) return { ok: false, code: "CREDITS_INSUFFICIENT" };
      const reservation = this.prepareRow("credit_reservations", {
        org_id: orgId,
        user_id: userId,
        amount,
        wallet_type: walletType,
        operation_type: operationType,
        operation_id: operationId,
        status: "reserved",
        expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        metadata: { splits },
      });
      reservations.push(reservation);
      return { ok: true, reservation_id: reservation.id, amount };
    }

    if (fn === "commit_credit_reservation" || fn === "release_credit_reservation") {
      const orgId = str("p_org_id");
      const userId = str("p_user_id");
      const reservationId = str("p_reservation_id");
      const reservation = table("credit_reservations").find((row) => String(row.id) === reservationId && row.org_id === orgId && row.user_id === userId);
      if (!reservation) return { ok: false, code: "NOT_FOUND" };
      if (reservation.status !== "reserved") return { ok: true, already: reservation.status };
      const meta = (reservation.metadata ?? {}) as Record<string, unknown>;
      const splits = Array.isArray(meta.splits) ? (meta.splits as Array<{ allocation_id?: string; amount?: number }>) : [];
      const allocations = table("credit_wallet_allocations");
      for (const split of splits) {
        const alloc = allocations.find((row) => String(row.id) === split.allocation_id && row.org_id === orgId);
        if (!alloc) continue;
        const take = Number(split.amount ?? 0);
        if (fn === "commit_credit_reservation") {
          alloc.balance = Number(alloc.balance ?? 0) - take;
          alloc.reserved = Math.max(Number(alloc.reserved ?? 0) - take, 0);
        } else {
          alloc.reserved = Math.max(Number(alloc.reserved ?? 0) - take, 0);
        }
        alloc.updated_at = now;
      }
      reservation.status = fn === "commit_credit_reservation" ? "committed" : "released";
      if (fn === "commit_credit_reservation") {
        reservation.expires_at = null;
        const firstAlloc = splits.length > 0 ? allocations.find((row) => String(row.id) === String(splits[0]?.allocation_id)) : undefined;
        const ledger = table("credit_ledger");
        const operationId = `spend:${reservationId}`;
        if (!ledger.some((row) => row.org_id === orgId && row.operation_type === reservation.operation_type && row.operation_id === operationId)) {
          ledger.push(
            this.prepareRow("credit_ledger", {
              org_id: orgId,
              user_id: userId,
              amount: -Number(reservation.amount ?? 0),
              source: "spend",
              wallet_type: reservation.wallet_type ?? firstAlloc?.wallet_type ?? "plan_credits",
              operation_type: reservation.operation_type,
              operation_id: operationId,
              metadata: { reservation_id: reservationId, splits },
              remaining: null,
              created_by: userId,
            }),
          );
        }
      }
      return { ok: true, status: reservation.status };
    }

    if (fn === "redeem_coupon_atomic") {
      const orgId = str("p_org_id");
      const couponId = str("p_coupon_id");
      const userId = str("p_user_id");
      const orderId = strOrNull("p_order_id");
      const coupons = table("coupon_codes");
      const coupon = coupons.find((row) => String(row.id) === couponId);
      if (!coupon) return { ok: false, code: "COUPON_INVALID" };
      if (String(coupon.status) !== "active") return { ok: false, code: "COUPON_INVALID" };
      if (coupon.starts_at && String(coupon.starts_at) > now) return { ok: false, code: "COUPON_INVALID" };
      if (coupon.expires_at && String(coupon.expires_at) < now) return { ok: false, code: "COUPON_EXPIRED" };
      if (coupon.global_limit !== null && coupon.global_limit !== undefined && Number(coupon.redeemed_count ?? 0) >= Number(coupon.global_limit)) return { ok: false, code: "COUPON_EXHAUSTED" };
      const redemptions = table("coupon_redemptions");
      const usedByUser = redemptions.filter((row) => row.org_id === orgId && row.coupon_id === couponId && row.user_id === userId && row.status === "redeemed").length;
      if (usedByUser >= Number(coupon.per_user_limit ?? 1)) return { ok: false, code: "COUPON_ALREADY_REDEEMED" };
      if (orderId && redemptions.some((row) => row.order_id === orderId && row.coupon_id === couponId)) return { ok: true, idempotent: true };
      const redemption = this.prepareRow("coupon_redemptions", {
        org_id: orgId,
        coupon_id: couponId,
        campaign_id: coupon.campaign_id ?? null,
        user_id: userId,
        order_id: orderId,
        status: "redeemed",
        discount_amount: 0,
        currency: coupon.currency ?? "INR",
      });
      redemptions.push(redemption);
      coupon.redeemed_count = Number(coupon.redeemed_count ?? 0) + 1;
      return { ok: true, redemption_id: redemption.id };
    }

    if (fn === "grant_credits_atomic") {
      const orgId = str("p_org_id");
      const userId = strOrNull("p_user_id");
      const amount = Number(args.p_amount);
      const source = str("p_source");
      const walletType = str("p_wallet_type");
      const operationType = str("p_operation_type");
      const operationId = strOrNull("p_operation_id");
      const expiresAt = strOrNull("p_expires_at");
      if (!Number.isFinite(amount) || amount <= 0) return { ok: false, code: "VALIDATION_ERROR" };
      const ledger = table("credit_ledger");
      const existing = operationId ? ledger.find((row) => row.org_id === orgId && row.operation_id === operationId && row.operation_type === operationType) : undefined;
      if (existing) return { ok: true, idempotent: true, ledger_id: existing.id };
      const entry = this.prepareRow("credit_ledger", {
        org_id: orgId,
        user_id: userId,
        amount,
        source,
        wallet_type: walletType,
        operation_type: operationType,
        operation_id: operationId,
        metadata: args.p_metadata ?? null,
        expires_at: expiresAt,
        remaining: amount,
        created_by: strOrNull("p_created_by"),
      });
      ledger.push(entry);
      const allocations = table("credit_wallet_allocations");
      let allocation = allocations.find((row) => row.org_id === orgId && (row.user_id ?? null) === userId && row.wallet_type === walletType && row.source === source && (row.expires_at ?? null) === expiresAt);
      if (!allocation) {
        allocation = this.prepareRow("credit_wallet_allocations", { org_id: orgId, user_id: userId, wallet_type: walletType, source, balance: amount, reserved: 0, expires_at: expiresAt });
        allocations.push(allocation);
      } else {
        allocation.balance = Number(allocation.balance ?? 0) + amount;
        allocation.updated_at = now;
      }
      return { ok: true, ledger_id: entry.id, allocation_id: allocation.id };
    }

    if (fn === "reverse_credits_atomic") {
      const orgId = str("p_org_id");
      const ledgerId = str("p_ledger_id");
      const reason = str("p_reason");
      const ledger = table("credit_ledger");
      const original = ledger.find((row) => String(row.id) === ledgerId && row.org_id === orgId);
      if (!original) return { ok: false, code: "NOT_FOUND" };
      const existing = ledger.find((row) => String(row.reverses_ledger_id ?? "") === ledgerId && row.org_id === orgId);
      if (existing) return { ok: true, idempotent: true, ledger_id: existing.id };
      const delta = -Number(original.amount ?? 0);
      const reversal = this.prepareRow("credit_ledger", {
        org_id: orgId,
        user_id: original.user_id ?? null,
        amount: delta,
        source: original.source,
        wallet_type: original.wallet_type,
        operation_type: "reversal",
        operation_id: `reversal:${ledgerId}`,
        metadata: { reason, reverses_ledger_id: ledgerId },
        reverses_ledger_id: ledgerId,
        remaining: null,
        created_by: strOrNull("p_created_by"),
      });
      ledger.push(reversal);
      const allocations = table("credit_wallet_allocations")
        .filter((row) => row.org_id === orgId && (row.user_id ?? null) === (original.user_id ?? null) && row.wallet_type === original.wallet_type)
        .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
      const allocation = allocations[0];
      if (allocation) {
        const nextBalance = Math.max(Number(allocation.balance ?? 0) + delta, 0);
        allocation.balance = nextBalance;
        allocation.reserved = Math.min(Number(allocation.reserved ?? 0), nextBalance);
        allocation.updated_at = now;
      }
      return { ok: true, ledger_id: reversal.id, amount: delta };
    }

    throw new Error(`Unsupported local RPC: ${fn}`);
  }

  async resetForTests(): Promise<void> {
    await this.writeData({ version: 1, seeded_at: nowIso(), tables: buildSeedData() });
  }
}
