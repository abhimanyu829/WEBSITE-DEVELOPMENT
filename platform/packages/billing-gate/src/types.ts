export type BillingGateFilter = Record<string, unknown>;

export interface BillingGateListOptions {
  orderBy?: string;
  ascending?: boolean;
  limit?: number;
}

/**
 * Minimal store contract consumed by the gate package. The platform's BaseStore
 * satisfies it structurally; tests may supply an in-memory fake.
 */
export interface BillingGateStore {
  getOne<T = Record<string, unknown>>(table: string, filter: BillingGateFilter): Promise<T | null>;
  list<T = Record<string, unknown>>(table: string, filter?: BillingGateFilter, options?: BillingGateListOptions): Promise<T[]>;
  insertRow(table: string, row: Record<string, unknown>): Promise<Record<string, unknown>>;
  updateRows(table: string, filter: BillingGateFilter, patch: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  writeAudit?(input: {
    org_id: string | null;
    actor_user_id: string | null;
    action: string;
    resource_type: string;
    resource_id?: string | null;
    metadata?: Record<string, unknown> | null;
  }): Promise<unknown>;
}

export interface BillingProfileRow {
  id: string;
  org_id: string;
  full_name: string;
  billing_email: string;
  company?: string | null;
  company_name?: string | null;
  gstin?: string | null;
  tax_id?: string | null;
  street?: string | null;
  address_line1?: string | null;
  city: string;
  state: string;
  state_code?: string | null;
  postal_code: string;
  country: string;
  phone?: string | null;
  billing_email_verified: boolean;
  billing_email_verified_at?: string | null;
  billing_phone_verified?: boolean;
  billing_phone_verified_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface BillingNormalizedProfile {
  fullName: string;
  billingEmail: string;
  company: string | null;
  taxId: string | null;
  street: string;
  city: string;
  state: string;
  stateCode: string | null;
  postalCode: string;
  country: string;
  phone: string | null;
  verified: boolean;
  verifiedAt: string | null;
  phoneVerified: boolean;
  phoneVerifiedAt: string | null;
}

export interface BillingProfileCompleteness {
  complete: boolean;
  verified: boolean;
  phoneVerified: boolean;
  missingFields: string[];
}

export interface BillingProfileEventInput {
  orgId: string;
  actorUserId?: string | null;
  eventType: string;
  metadata?: Record<string, unknown>;
  store: BillingGateStore;
}

export interface BillingVerificationRow {
  id: string;
  org_id: string;
  email: string;
  code_hash: string;
  expires_at: string;
  attempts: number;
  max_attempts: number;
  consumed_at?: string | null;
  invalidated_at?: string | null;
  created_at?: string;
  metadata?: Record<string, unknown> | null;
}

export type BillingVerificationDelivery = (input: {
  to: string;
  code: string;
  expiresAt: string;
}) => Promise<void | { delivered: boolean; simulated?: boolean }> | void;

export interface BillingPhoneVerificationRow {
  id: string;
  org_id: string;
  phone: string;
  code_hash: string;
  expires_at: string;
  attempts: number;
  max_attempts: number;
  consumed_at?: string | null;
  invalidated_at?: string | null;
  delivery_status?: string;
  delivery_error?: string | null;
  provider_message_id?: string | null;
  created_at?: string;
  metadata?: Record<string, unknown> | null;
}

export type BillingPhoneVerificationDelivery = (input: {
  to: string;
  code: string;
  expiresAt: string;
}) => Promise<void | { delivered: boolean; providerMessageId?: string | null }> | void;
