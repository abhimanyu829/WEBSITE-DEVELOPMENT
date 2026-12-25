export type CustomProviderErrorCode =
  | "API_KEY_MISSING"
  | "BASE_URL_INVALID"
  | "BASE_URL_BLOCKED"
  | "PROVIDER_UNAUTHORIZED"
  | "PROVIDER_RATE_LIMITED"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_ERROR"
  | "PROVIDER_BAD_RESPONSE"
  | "UNSUPPORTED_PROVIDER_TYPE"
  | "PLAN_NOT_ALLOWED"
  | "MODEL_NOT_ALLOWED"
  | "TOKEN_LIMIT_EXCEEDED";

export class ProviderError extends Error {
  readonly code: CustomProviderErrorCode;
  readonly providerKey: string;
  readonly httpStatus: number | undefined;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: CustomProviderErrorCode,
    providerKey: string,
    message: string,
    options: { httpStatus?: number; retryable?: boolean; details?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
    this.providerKey = providerKey;
    this.httpStatus = options.httpStatus;
    this.retryable = options.retryable === true;
    this.details = options.details;
  }
}

/** Strips any occurrence of a secret value from a provider error/body before storing or returning it. */
export function redactSecret(value: string, secret: string | null | undefined): string {
  let text = String(value ?? "");
  const token = secret?.trim();
  if (token && token.length >= 4) text = text.split(token).join("[REDACTED]");
  return text.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]").slice(0, 500);
}
