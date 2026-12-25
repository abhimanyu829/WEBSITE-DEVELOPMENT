export interface ApiResult<T = unknown> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
  code: string | null;
}

/** Thin browser fetch wrapper for the `{ data }` / `{ error }` API envelope. */
export async function apiRequest<T = unknown>(
  url: string,
  options: { method?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  try {
    const method = options.method ?? "GET";
    const init: RequestInit = { method };
    if (options.body !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(options.body);
    }
    const response = await fetch(url, init);
    const json = (await response.json().catch(() => ({}))) as {
      data?: T;
      error?: { message?: string; code?: string };
    };
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        data: null,
        error: json?.error?.message ?? "Request failed.",
        code: json?.error?.code ?? null,
      };
    }
    return { ok: true, status: response.status, data: (json?.data ?? null) as T | null, error: null, code: null };
  } catch {
    return { ok: false, status: 0, data: null, error: "Network error. Check your connection and try again.", code: "NETWORK_ERROR" };
  }
}

export function formatInrAmount(value: unknown): string {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return "Rs 0";
  return `Rs ${amount.toLocaleString("en-IN")}`;
}

export function text(value: unknown, fallback = "-"): string {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value);
}
