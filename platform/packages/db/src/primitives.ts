export type FilterValue = string | number | boolean | null | undefined | Array<string | number>;
/**
 * Row filters come from loosely typed extension rows in many services, so the
 * filter map accepts unknown values while adapters still only send primitive
 * equality / IN / IS NULL predicates to the database.
 */
export type Filter = Record<string, unknown>;
export type AnyRow = Record<string, unknown>;

export interface ListOptions {
  orderBy?: string;
  ascending?: boolean;
  limit?: number;
}

export abstract class BasePrimitives {
  abstract select(table: string, filter: Filter): Promise<AnyRow[]>;
  abstract insertRow(table: string, row: AnyRow): Promise<AnyRow>;
  abstract updateRows(table: string, filter: Filter, patch: AnyRow): Promise<AnyRow[]>;
  abstract deleteRows(table: string, filter: Filter): Promise<number>;

  /** Optional Postgres RPC bridge used for atomic extension operations. */
  async rpc<T = unknown>(_fn: string, _args: Record<string, unknown>): Promise<T> {
    throw new Error("RPC is only available on the Supabase store backend.");
  }
}

export function matchesFilter(row: AnyRow, filter: Filter): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (expected === undefined) continue;
    const actual = row[key];
    if (Array.isArray(expected)) {
      if (!expected.includes(actual as string | number)) return false;
    } else if (expected === null) {
      if (actual !== null && actual !== undefined) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

export function stripUndefined<T extends AnyRow>(row: T): T {
  const out: AnyRow = {};
  for (const [key, value] of Object.entries(row)) {
    if (value !== undefined) out[key] = value;
  }
  return out as T;
}
