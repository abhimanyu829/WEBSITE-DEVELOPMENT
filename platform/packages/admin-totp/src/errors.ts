export type TotpErrorCode =
  | "INVALID_FORMAT"
  | "INVALID_CODE"
  | "INVALID_DEVICE"
  | "CODE_REPLAYED"
  | "RATE_LIMITED"
  | "LOCKED_OUT"
  | "NO_ENROLLMENT"
  | "ALREADY_ENROLLED"
  | "DECRYPTION_FAILED"
  | "SESSION_INVALID"
  | "SESSION_EXPIRED"
  | "SESSION_REVOKED"
  | "RECOVERY_CODE_INVALID"
  | "RECOVERY_CODES_EXHAUSTED"
  | "CONFIG_ERROR";

const DEFAULT_STATUS: Record<TotpErrorCode, number> = {
  INVALID_FORMAT: 400,
  INVALID_CODE: 401,
  INVALID_DEVICE: 401,
  CODE_REPLAYED: 401,
  RATE_LIMITED: 429,
  LOCKED_OUT: 429,
  NO_ENROLLMENT: 400,
  ALREADY_ENROLLED: 409,
  DECRYPTION_FAILED: 401,
  SESSION_INVALID: 404,
  SESSION_EXPIRED: 404,
  SESSION_REVOKED: 404,
  RECOVERY_CODE_INVALID: 401,
  RECOVERY_CODES_EXHAUSTED: 401,
  CONFIG_ERROR: 503,
};

/** Internal error type for the TOTP package. Messages are generic and never carry secrets. */
export class TotpError extends Error {
  readonly code: TotpErrorCode;
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(code: TotpErrorCode, message: string, options: { status?: number; retryAfterSeconds?: number } = {}) {
    super(message);
    this.name = "TotpError";
    this.code = code;
    this.status = options.status ?? DEFAULT_STATUS[code];
    if (options.retryAfterSeconds !== undefined) this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function isTotpError(error: unknown): error is TotpError {
  return error instanceof TotpError;
}
