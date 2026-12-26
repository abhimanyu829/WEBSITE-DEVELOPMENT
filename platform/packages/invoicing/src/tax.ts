import type { CalculatedInvoiceLine, InvoiceLineInput, InvoiceTaxType, InvoiceTotals } from "./types";

export function round2(value: number): number {
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function resolveTaxType(input: {
  sellerState?: string | null;
  sellerStateCode?: string | null;
  sellerGstin?: string | null;
  buyerState?: string | null;
  buyerStateCode?: string | null;
  buyerCountry?: string | null;
  buyerGstin?: string | null;
}): InvoiceTaxType {
  const country = (input.buyerCountry ?? "IN").trim().toUpperCase() || "IN";
  if (country !== "IN") return "export";
  const sellerCode =
    (input.sellerStateCode ?? "").trim() ||
    (/^[0-9]{2}[A-Z0-9]{13}$/i.test(input.sellerGstin ?? "") ? String(input.sellerGstin).slice(0, 2) : "");
  const buyerCode =
    (input.buyerStateCode ?? "").trim() ||
    (/^[0-9]{2}[A-Z0-9]{13}$/i.test(input.buyerGstin ?? "") ? String(input.buyerGstin).slice(0, 2) : "");
  if (sellerCode && buyerCode) return sellerCode === buyerCode ? "intra_state" : "inter_state";
  const sellerState = (input.sellerState ?? "").trim().toLowerCase();
  const buyerState = (input.buyerState ?? "").trim().toLowerCase();
  if (sellerState && buyerState) return sellerState === buyerState ? "intra_state" : "inter_state";
  return "intra_state";
}

/**
 * Computes Indian GST totals.
 *
 * Prices in the platform catalog are GST-inclusive, so by default each line's
 * gross amount is decomposed into taxable value + GST. The invoice total
 * therefore always equals the amount actually paid (never inflated on top).
 * Export invoices carry zero GST. Round-off is applied to the nearest rupee.
 */
export function calculateInvoiceTotals(input: {
  items: InvoiceLineInput[];
  sellerState?: string | null;
  sellerStateCode?: string | null;
  sellerGstin?: string | null;
  buyerState?: string | null;
  buyerStateCode?: string | null;
  buyerCountry?: string | null;
  buyerGstin?: string | null;
  defaultGstRate?: number;
  taxInclusive?: boolean;
}): InvoiceTotals {
  if (!Array.isArray(input.items) || input.items.length === 0) throw new Error("At least one invoice line item is required.");
  const defaultGstRate = Number.isFinite(Number(input.defaultGstRate)) ? Math.max(0, Number(input.defaultGstRate ?? 18)) : 18;
  const taxInclusive = input.taxInclusive !== false;
  const taxType = resolveTaxType(input);
  const lines: CalculatedInvoiceLine[] = [];
  let subtotal = 0;
  let discountAmount = 0;
  let taxableAmount = 0;
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;
  let totalBeforeRound = 0;
  let maxRate = 0;

  input.items.forEach((item, index) => {
    const quantity = Number(item.quantity ?? 1);
    const unitPrice = Number(item.unitPrice);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Invoice line quantity must be positive.");
    if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new Error("Invoice line price must be a non-negative number.");
    const discount = Math.max(0, Number(item.discountAmount ?? 0));
    const gross = round2(quantity * unitPrice - discount);
    const rate = taxType === "export" ? 0 : Math.max(0, Number(item.gstRate ?? defaultGstRate));
    maxRate = Math.max(maxRate, rate);
    let taxable: number;
    let tax: number;
    let lineTotal: number;
    if (taxType === "export" || rate === 0) {
      taxable = gross;
      tax = 0;
      lineTotal = gross;
    } else if (taxInclusive) {
      taxable = round2(gross / (1 + rate / 100));
      tax = round2(gross - taxable);
      lineTotal = gross;
    } else {
      taxable = gross;
      tax = round2(gross * (rate / 100));
      lineTotal = round2(gross + tax);
    }
    const cgst = taxType === "intra_state" ? round2(tax / 2) : 0;
    const sgst = taxType === "intra_state" ? round2(tax - cgst) : 0;
    const igst = taxType === "inter_state" ? tax : 0;
    const line: CalculatedInvoiceLine = {
      position: index,
      description: item.description,
      hsn_sac_code: item.hsnSacCode ?? "998314",
      quantity,
      unit_price: round2(unitPrice),
      discount_amount: round2(discount),
      taxable_amount: taxable,
      gst_rate: rate,
      cgst_rate: taxType === "intra_state" ? round2(rate / 2) : 0,
      sgst_rate: taxType === "intra_state" ? round2(rate / 2) : 0,
      igst_rate: taxType === "inter_state" ? rate : 0,
      cgst_amount: cgst,
      sgst_amount: sgst,
      igst_amount: igst,
      line_total: lineTotal,
    };
    lines.push(line);
    subtotal = round2(subtotal + taxable);
    discountAmount = round2(discountAmount + discount);
    taxableAmount = round2(taxableAmount + taxable);
    cgstAmount = round2(cgstAmount + cgst);
    sgstAmount = round2(sgstAmount + sgst);
    igstAmount = round2(igstAmount + igst);
    totalBeforeRound = round2(totalBeforeRound + lineTotal);
  });

  const totalAmount = Math.round(totalBeforeRound);
  const roundOff = round2(totalAmount - totalBeforeRound);
  const halfRate = round2(maxRate / 2);
  return {
    taxType,
    placeOfSupply:
      taxType === "export"
        ? String(input.buyerCountry ?? "").toUpperCase()
        : String(input.buyerState ?? input.sellerState ?? "").trim(),
    subtotal,
    discountAmount,
    taxableAmount,
    cgstRate: taxType === "intra_state" ? halfRate : 0,
    cgstAmount,
    sgstRate: taxType === "intra_state" ? halfRate : 0,
    sgstAmount,
    igstRate: taxType === "inter_state" ? round2(maxRate) : 0,
    igstAmount,
    taxAmount: round2(cgstAmount + sgstAmount + igstAmount),
    totalBeforeRound,
    roundOff,
    totalAmount,
    lines,
  };
}
