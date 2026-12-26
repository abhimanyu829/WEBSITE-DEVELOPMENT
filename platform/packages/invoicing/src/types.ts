export interface InvoiceStore {
  getOne<T = Record<string, unknown>>(table: string, filter: Record<string, unknown>): Promise<T | null>;
  list<T = Record<string, unknown>>(table: string, filter?: Record<string, unknown>, options?: { orderBy?: string; ascending?: boolean; limit?: number }): Promise<T[]>;
  insertRow(table: string, row: Record<string, unknown>): Promise<Record<string, unknown>>;
  updateRows(table: string, filter: Record<string, unknown>, patch: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  rpc?<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T>;
}

export interface CompanyBillingSettings {
  id?: string;
  singleton_key: string;
  legal_name: string;
  company_name: string;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state: string | null;
  state_code: string | null;
  postal_code: string | null;
  country: string;
  gstin: string | null;
  pan: string | null;
  support_email: string | null;
  billing_email: string | null;
  phone: string | null;
  invoice_prefix: string;
  default_currency: string;
  default_gst_rate: number;
  invoice_terms: string | null;
  bank_name: string | null;
  bank_account: string | null;
  ifsc: string | null;
  invoice_footer: string | null;
}

export const DEFAULT_COMPANY_BILLING_SETTINGS: CompanyBillingSettings = {
  singleton_key: "default",
  legal_name: "ABHIBHIDEVELOPER Studio",
  company_name: "ABHIBHIDEVELOPER Studio",
  address_line1: "Update the registered billing address in Admin > Billing settings",
  address_line2: null,
  city: "Bengaluru",
  state: "Karnataka",
  state_code: "29",
  postal_code: "560001",
  country: "IN",
  gstin: null,
  pan: null,
  support_email: "support@abhibhideveloper.tech",
  billing_email: null,
  phone: null,
  invoice_prefix: "ABD",
  default_currency: "INR",
  default_gst_rate: 18,
  invoice_terms: "Payment is due upon receipt. This is a computer-generated tax invoice.",
  bank_name: null,
  bank_account: null,
  ifsc: null,
  invoice_footer: "Thank you for building with ABHIBHIDEVELOPER Studio.",
};

export interface InvoiceLineInput {
  description: string;
  quantity?: number;
  unitPrice: number;
  gstRate?: number;
  hsnSacCode?: string | null;
  discountAmount?: number;
}

export interface CalculatedInvoiceLine {
  position: number;
  description: string;
  hsn_sac_code: string | null;
  quantity: number;
  unit_price: number;
  discount_amount: number;
  taxable_amount: number;
  gst_rate: number;
  cgst_rate: number;
  sgst_rate: number;
  igst_rate: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  line_total: number;
}

export type InvoiceTaxType = "intra_state" | "inter_state" | "export";

export interface InvoiceTotals {
  taxType: InvoiceTaxType;
  placeOfSupply: string;
  subtotal: number;
  discountAmount: number;
  taxableAmount: number;
  cgstRate: number;
  cgstAmount: number;
  sgstRate: number;
  sgstAmount: number;
  igstRate: number;
  igstAmount: number;
  taxAmount: number;
  totalBeforeRound: number;
  roundOff: number;
  totalAmount: number;
  lines: CalculatedInvoiceLine[];
}

export interface InvoiceRecord {
  id: string;
  org_id: string;
  user_id?: string | null;
  invoice_number: string;
  financial_year: string;
  sequence_number: number;
  status: "pending" | "issued" | "void" | "refunded";
  payment_status?: string;
  payment_kind?: string;
  razorpay_payment_id: string;
  razorpay_order_id?: string | null;
  razorpay_subscription_id?: string | null;
  currency: string;
  seller_name: string;
  seller_address?: string | null;
  seller_city?: string | null;
  seller_state?: string | null;
  seller_state_code?: string | null;
  seller_postal_code?: string | null;
  seller_country?: string | null;
  seller_gstin?: string | null;
  seller_pan?: string | null;
  seller_email?: string | null;
  seller_phone?: string | null;
  buyer_name: string;
  buyer_contact_name?: string | null;
  buyer_email?: string | null;
  buyer_phone?: string | null;
  buyer_address?: string | null;
  buyer_city?: string | null;
  buyer_state?: string | null;
  buyer_state_code?: string | null;
  buyer_postal_code?: string | null;
  buyer_country?: string | null;
  buyer_gstin?: string | null;
  place_of_supply?: string | null;
  tax_type: InvoiceTaxType;
  subtotal: number;
  discount_amount: number;
  taxable_amount: number;
  cgst_rate: number;
  cgst_amount: number;
  sgst_rate: number;
  sgst_amount: number;
  igst_rate: number;
  igst_amount: number;
  tax_amount: number;
  round_off: number;
  total_amount: number;
  amount_in_words: string;
  description?: string | null;
  issued_at: string;
  paid_at?: string | null;
  pdf_storage_path?: string | null;
  pdf_sha256?: string | null;
  pdf_status?: "pending" | "generated" | "failed";
  pdf_generated_at?: string | null;
  pdf_attempts?: number;
  pdf_last_error?: string | null;
  pdf_next_retry_at?: string | null;
  email_status?: "pending" | "sent" | "failed" | "skipped";
  email_sent_at?: string | null;
  email_attempts?: number;
  email_last_error?: string | null;
  email_next_retry_at?: string | null;
  voided_at?: string | null;
  voided_by?: string | null;
  void_reason?: string | null;
  refunded_at?: string | null;
  refunded_by?: string | null;
  refund_reason?: string | null;
  refund_amount?: number | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
  updated_at?: string;
}

export interface InvoiceLineItemRecord {
  id?: string;
  invoice_id: string;
  org_id?: string;
  position: number;
  description: string;
  hsn_sac_code?: string | null;
  quantity: number;
  unit_price: number;
  discount_amount?: number;
  taxable_amount: number;
  gst_rate: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  line_total: number;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
}

export interface InvoiceEventRecord {
  id?: string;
  invoice_id: string;
  org_id: string;
  event_type: string;
  actor_type: "system" | "user" | "admin";
  actor_user_id?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  created_at?: string;
}
