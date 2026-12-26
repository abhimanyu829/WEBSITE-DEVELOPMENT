const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(value: number): string {
  if (value < 20) return ONES[value] ?? "";
  const tens = Math.floor(value / 10);
  const ones = value % 10;
  return `${TENS[tens]}${ones > 0 ? ` ${ONES[ones]}` : ""}`;
}

function belowThousand(value: number): string {
  const hundred = Math.floor(value / 100);
  const remainder = value % 100;
  const parts: string[] = [];
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (remainder > 0) parts.push(belowHundred(remainder));
  return parts.join(" ");
}

/** Converts a non-negative integer into the Indian numbering system (crore/lakh/thousand). */
export function integerToIndianWords(value: number): string {
  let remaining = Math.floor(Math.abs(value));
  if (remaining === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(remaining / 10_000_000);
  remaining -= crore * 10_000_000;
  const lakh = Math.floor(remaining / 100_000);
  remaining -= lakh * 100_000;
  const thousand = Math.floor(remaining / 1_000);
  remaining -= thousand * 1_000;
  const hundred = Math.floor(remaining / 100);
  remaining -= hundred * 100;
  if (crore > 0) parts.push(`${integerToIndianWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${belowThousand(thousand)} Thousand`);
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (remaining > 0) parts.push(belowHundred(remaining));
  return parts.join(" ");
}

/** Indian amount in words, e.g. "Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven Only". */
export function amountInWords(amount: number, currencyName = "Rupees"): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const paiseTotal = Math.round(Math.abs(safe) * 100);
  const rupees = Math.floor(paiseTotal / 100);
  const paise = paiseTotal % 100;
  const sign = safe < 0 ? "Minus " : "";
  const rupeePart = `${currencyName} ${integerToIndianWords(rupees)}`;
  if (paise > 0) return `${sign}${rupeePart} and Paise ${belowHundred(paise)} Only`;
  return `${sign}${rupeePart} Only`;
}
