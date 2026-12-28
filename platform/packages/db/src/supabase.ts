import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { readEnv } from "@getlayers/shared/env";
import { AppError, FEATURE_LABELS, type EntitlementRow, type FeatureKey } from "@getlayers/shared";
import { BaseStore, nowIso } from "./base-store";
import { LocalStore } from "./local";
import { stripUndefined, type AnyRow, type Filter } from "./primitives";

const BOOLEAN_FEATURES = new Set<FeatureKey>(["mcp_access", "premium_models"]);

function isDemoFallbackAllowed(): boolean {
  const flag = readEnv("ALLOW_DEMO_MODE")?.toLowerCase();
  if (flag === "true" || flag === "1") return true;
  if (flag === "false" || flag === "0") return false;
  const nodeEnv = readEnv("NODE_ENV")?.toLowerCase();
  return nodeEnv === "development" || nodeEnv === "test";
}

function isMissingSchemaError(message: string): boolean {
  return (
    /Could not find the table ['"]?public\.[a-z0-9_]+['"]? in the schema cache/i.test(message) ||
    /relation "public\.[a-z0-9_]+" does not exist/i.test(message) ||
    /\bPGRST205\b/.test(message)
  );
}

interface SupabaseResult {
  data: unknown[] | null;
  error: { message: string } | null;
}

interface FilterableQuery extends PromiseLike<SupabaseResult> {
  in(column: string, values: readonly (string | number)[]): FilterableQuery;
  is(column: string, value: null): FilterableQuery;
  eq(column: string, value: string | number | boolean): FilterableQuery;
  select(columns?: string): FilterableQuery;
  order(column: string, options?: { ascending?: boolean }): FilterableQuery;
  limit(count: number): FilterableQuery;
}

function applyFilter(query: FilterableQuery, filter: Filter): FilterableQuery {
  let q = query;
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) q = q.in(key, value as Array<string | number>);
    else if (value === null) q = q.is(key, null);
    else q = q.eq(key, value as string | number | boolean);
  }
  return q;
}

function asQuery(builder: unknown): FilterableQuery {
  return builder as FilterableQuery;
}

/**
 * Supabase Postgres adapter using the service-role key on the server.
 * Tenant scoping is applied explicitly in every BaseStore filter and is
 * additionally protected by RLS policies for any direct/anon access.
 */
export class SupabaseStore extends BaseStore {
  private readonly client: SupabaseClient;
  private schemaFallbackActive = false;
  private fallbackLocalStore: LocalStore | null = null;

  constructor(url: string, serviceRoleKey: string) {
    super();
    this.client = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { "x-application-name": "getlayers-platform" } },
    });
  }

  get backend(): "local" | "supabase" {
    return this.schemaFallbackActive ? "local" : "supabase";
  }

  /**
   * Local development can point SUPABASE_URL at a project whose migrations
   * have not been pushed yet. In demo mode only, transparently switch to the
   * zero-config local JSON store instead of crashing every request with a
   * missing-table schema cache error. Production (ALLOW_DEMO_MODE=false or
   * NODE_ENV=production) never falls back and still fails closed.
   */
  private useSchemaFallback(errorMessage: string): boolean {
    if (!isMissingSchemaError(errorMessage) || !isDemoFallbackAllowed()) return false;
    if (!this.schemaFallbackActive) {
      this.schemaFallbackActive = true;
      console.warn("[db] Supabase schema is missing required tables; falling back to the local demo store for this process. Run database migrations to use Supabase.");
    }
    return true;
  }

  private localFallback(): LocalStore {
    if (!this.fallbackLocalStore) this.fallbackLocalStore = new LocalStore();
    return this.fallbackLocalStore;
  }

  async select(table: string, filter: Filter): Promise<AnyRow[]> {
    if (this.schemaFallbackActive) return this.localFallback().select(table, filter);
    const query = applyFilter(asQuery(this.client.from(table).select("*")), filter);
    const { data, error } = await query;
    if (error) {
      if (this.useSchemaFallback(error.message)) return this.localFallback().select(table, filter);
      throw new Error(`[db:${table}:select] ${error.message}`);
    }
    return (data ?? []) as AnyRow[];
  }

  /**
   * Pushes ordering and limits down to Postgres instead of loading every row
   * into application memory (critical for cross-tenant cron workers).
   */
  override async list<T = AnyRow>(table: string, filter: Filter = {}, options: { orderBy?: string; ascending?: boolean; limit?: number } = {}): Promise<T[]> {
    if (this.schemaFallbackActive) return this.localFallback().list<T>(table, filter, options);
    let query = applyFilter(asQuery(this.client.from(table).select("*")), filter);
    if (options.orderBy) query = query.order(options.orderBy, { ascending: options.ascending !== false });
    if (typeof options.limit === "number" && Number.isFinite(options.limit)) {
      query = query.limit(Math.max(0, Math.trunc(options.limit)));
    }
    const { data, error } = await query;
    if (error) {
      if (this.useSchemaFallback(error.message)) return this.localFallback().list<T>(table, filter, options);
      throw new Error(`[db:${table}:list] ${error.message}`);
    }
    return (data ?? []) as T[];
  }

  async insertRow(table: string, row: AnyRow): Promise<AnyRow> {
    if (this.schemaFallbackActive) return this.localFallback().insertRow(table, row);
    const payload = stripUndefined(row);
    const { data, error } = await this.client.from(table).insert(payload).select("*").single();
    if (error) {
      if (this.useSchemaFallback(error.message)) return this.localFallback().insertRow(table, row);
      throw new Error(`[db:${table}:insert] ${error.message}`);
    }
    return data as AnyRow;
  }

  async updateRows(table: string, filter: Filter, patch: AnyRow): Promise<AnyRow[]> {
    if (this.schemaFallbackActive) return this.localFallback().updateRows(table, filter, patch);
    const payload = stripUndefined(patch);
    const query = applyFilter(asQuery(this.client.from(table).update(payload)), filter).select("*");
    const { data, error } = await query;
    if (error) {
      if (this.useSchemaFallback(error.message)) return this.localFallback().updateRows(table, filter, patch);
      throw new Error(`[db:${table}:update] ${error.message}`);
    }
    return (data ?? []) as AnyRow[];
  }

  async deleteRows(table: string, filter: Filter): Promise<number> {
    if (this.schemaFallbackActive) return this.localFallback().deleteRows(table, filter);
    const query = applyFilter(asQuery(this.client.from(table).delete()), filter).select("id");
    const { data, error } = await query;
    if (error) {
      if (this.useSchemaFallback(error.message)) return this.localFallback().deleteRows(table, filter);
      throw new Error(`[db:${table}:delete] ${error.message}`);
    }
    return (data ?? []).length;
  }

  override async rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> {
    if (this.schemaFallbackActive) return this.localFallback().rpc<T>(fn, args);
    const { data, error } = await this.client.rpc(fn, args);
    if (error) throw new Error(`[db:rpc:${fn}] ${error.message}`);
    return data as T;
  }

  /**
   * Atomic consumption uses the `consume_entitlement` Postgres function
   * (SELECT ... FOR UPDATE on the entitlement row) so concurrent AI edits,
   * deploys and MCP calls cannot race past the plan limit.
   */
  override async consumeEntitlement(orgId: string, feature: FeatureKey, amount = 1): Promise<EntitlementRow> {
    if (this.schemaFallbackActive) return super.consumeEntitlement(orgId, feature, amount);
    if (BOOLEAN_FEATURES.has(feature) || feature === "project_limit") {
      return super.consumeEntitlement(orgId, feature, amount);
    }
    await this.checkEntitlement(orgId, feature, amount);
    if (this.schemaFallbackActive) return super.consumeEntitlement(orgId, feature, amount);
    const { data, error } = await this.client.rpc("consume_entitlement", { p_org_id: orgId, p_feature: feature, p_amount: amount });
    if (error) throw new Error(`[db:entitlements:consume] ${error.message}`);
    const result = (data ?? {}) as { allowed?: boolean; reason?: string; used?: number; limit?: number; entitlement?: EntitlementRow };
    if (!result.allowed) {
      const label = FEATURE_LABELS[feature] ?? feature;
      const org = await this.requireOrg(orgId);
      throw new AppError("ENTITLEMENT_REQUIRED", `You have reached the ${label.toLowerCase()} limit on the ${org.plan} plan. Upgrade to continue.`, 402, {
        feature,
        used: result.used,
        limit: result.limit,
        plan: org.plan,
      });
    }
    if (!result.entitlement) throw new Error("[db:entitlements:consume] RPC returned no entitlement row");
    return result.entitlement;
  }

  override async refundEntitlement(orgId: string, feature: FeatureKey, amount = 1): Promise<EntitlementRow> {
    if (this.schemaFallbackActive) return super.refundEntitlement(orgId, feature, amount);
    if (BOOLEAN_FEATURES.has(feature) || feature === "project_limit") return super.refundEntitlement(orgId, feature, amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new AppError("VALIDATION_ERROR", "Refund amount must be positive.", 400);
    const { data, error } = await this.client.rpc("refund_entitlement", { p_org_id: orgId, p_feature: feature, p_amount: Math.trunc(amount) });
    if (error) throw new Error(`[db:entitlements:refund] ${error.message}`);
    const result = (data ?? {}) as { allowed?: boolean; entitlement?: EntitlementRow };
    if (!result.allowed || !result.entitlement) throw new Error("[db:entitlements:refund] RPC rejected refund");
    return result.entitlement;
  }

  async healthcheck(): Promise<boolean> {
    if (this.schemaFallbackActive) {
      const count = await this.localFallback().count("organizations");
      return count >= 0;
    }
    const { error } = await this.client.from("organizations").select("id").limit(1);
    if (error && this.useSchemaFallback(error.message)) {
      const count = await this.localFallback().count("organizations");
      return count >= 0;
    }
    return !error;
  }
}

/**
 * Local store helpers that mirror Postgres defaults when inserts happen
 * outside Supabase. Kept exported so tests can create deterministic rows.
 */
export function clientRowId(): string {
  return randomUUID();
}

export function withTimestamps<T extends AnyRow>(row: T): T & { created_at: string; updated_at: string } {
  const now = nowIso();
  const createdAt = typeof row.created_at === "string" ? row.created_at : now;
  const updatedAt = typeof row.updated_at === "string" ? row.updated_at : now;
  return { ...row, created_at: createdAt, updated_at: updatedAt };
}
