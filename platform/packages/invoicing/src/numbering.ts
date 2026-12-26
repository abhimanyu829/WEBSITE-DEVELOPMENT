import type { InvoiceStore } from "./types";

export interface FinancialYearInfo {
  financialYear: string;
  startYear: number;
  endYear: number;
}

/**
 * Indian financial year (1 April – 31 March) computed in IST so invoices
 * issued just after midnight IST fall in the correct year.
 */
export function financialYearFor(date: Date = new Date()): FinancialYearInfo {
  const istMillis = date.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMillis);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth(); // 0 = January, 3 = April
  const startYear = month >= 3 ? year : year - 1;
  const endYear = startYear + 1;
  const endShort = String(endYear % 100).padStart(2, "0");
  return { financialYear: `${startYear}-${endShort}`, startYear, endYear };
}

export function formatInvoiceNumber(prefix: string, financialYear: string, sequence: number): string {
  const cleanPrefix = (prefix || "ABD").trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "ABD";
  return `${cleanPrefix}/${financialYear}/${String(sequence).padStart(4, "0")}`;
}

let localSequenceMutex: Promise<unknown> = Promise.resolve();

/**
 * Allocates the next sequential invoice number for a financial year.
 * Uses the Postgres `increment_invoice_sequence` RPC when available so the
 * increment is atomic across instances; the local JSON adapter falls back to a
 * serialized read-modify-write in process.
 */
export async function allocateInvoiceNumber(input: {
  store: InvoiceStore;
  prefix?: string | null;
  date?: Date;
}): Promise<{ financialYear: string; sequence: number; invoiceNumber: string }> {
  const { financialYear } = financialYearFor(input.date ?? new Date());
  let sequence: number | null = null;
  if (typeof input.store.rpc === "function") {
    try {
      const rawResult = await input.store.rpc<number | string | { next_number?: number; last_number?: number }>("increment_invoice_sequence", {
        p_financial_year: financialYear,
      });
      const numericResult = typeof rawResult === "string" ? Number(rawResult) : rawResult;
      if (typeof numericResult === "number" && Number.isFinite(numericResult)) sequence = Math.trunc(numericResult);
      else if (numericResult && typeof numericResult === "object") {
        const candidate = Number(numericResult.next_number ?? numericResult.last_number ?? NaN);
        if (Number.isFinite(candidate)) sequence = Math.trunc(candidate);
      }
    } catch {
      sequence = null;
    }
  }
  if (sequence === null) {
    sequence = await new Promise<number>((resolve, reject) => {
      const run = localSequenceMutex.then(async () => {
        const existing = await input.store.getOne<Record<string, unknown>>("invoice_number_sequences", { financial_year: financialYear });
        if (!existing) {
          const created = await input.store.insertRow("invoice_number_sequences", {
            financial_year: financialYear,
            last_number: 1,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
          return Number(created.last_number ?? 1);
        }
        const current = Number(existing.last_number ?? 0);
        const next = current + 1;
        const updated = await input.store.updateRows(
          "invoice_number_sequences",
          { id: existing.id, last_number: current },
          { last_number: next, updated_at: new Date().toISOString() },
        );
        if (updated.length === 0) {
          // Concurrent writer won the race; retry by recursing through the mutex.
          const latest = await input.store.getOne<Record<string, unknown>>("invoice_number_sequences", { financial_year: financialYear });
          const retryNext = Number(latest?.last_number ?? current) + 1;
          await input.store.updateRows(
            "invoice_number_sequences",
            { id: existing.id },
            { last_number: retryNext, updated_at: new Date().toISOString() },
          );
          return retryNext;
        }
        return next;
      });
      localSequenceMutex = run.catch(() => undefined);
      run.then(resolve, reject);
    });
  }
  return {
    financialYear,
    sequence,
    invoiceNumber: formatInvoiceNumber(input.prefix ?? "ABD", financialYear, sequence),
  };
}
