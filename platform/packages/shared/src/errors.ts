import { readEnv } from "./env";

export type ErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "CONFLICT"
  | "ENTITLEMENT_REQUIRED"
  | "RATE_LIMITED"
  | "MODEL_DISABLED"
  | "MODEL_NOT_AVAILABLE"
  | "PROVIDER_NOT_CONFIGURED"
  | "PROVIDER_ERROR"
  | "SERVICE_UNAVAILABLE"
  | "BUILD_FAILED"
  | "PAYMENT_ERROR"
  | "INVALID_SIGNATURE"
  | "BILLING_PROFILE_MISSING"
  | "BILLING_PROFILE_INCOMPLETE"
  | "BILLING_EMAIL_UNVERIFIED"
  | "BILLING_PHONE_UNVERIFIED"
  | "BILLING_VERIFICATION_NOT_FOUND"
  | "BILLING_VERIFICATION_EXPIRED"
  | "BILLING_VERIFICATION_INVALID"
  | "BILLING_VERIFICATION_TOO_MANY_ATTEMPTS"
  | "BILLING_PHONE_OTP_NOT_FOUND"
  | "BILLING_PHONE_OTP_EXPIRED"
  | "BILLING_PHONE_OTP_INVALID"
  | "BILLING_PHONE_OTP_TOO_MANY_ATTEMPTS"
  | "BILLING_PHONE_OTP_RATE_LIMITED"
  | "BILLING_PHONE_OTP_DELIVERY_FAILED"
  | "SANDBOX_UNAVAILABLE"
  | "READ_BEFORE_WRITE_REQUIRED"
  | "PATCH_FAILED"
  | "STUDIO_VERIFICATION_FAILED"
  | "DEMO_DISABLED"
  | "FEATURE_RESTRICTED"
  | "CAPACITY_EXHAUSTED"
  | "COUPON_INVALID"
  | "COUPON_EXPIRED"
  | "COUPON_EXHAUSTED"
  | "COUPON_INELIGIBLE"
  | "COUPON_ALREADY_REDEEMED"
  | "CREDITS_INSUFFICIENT"
  | "CONNECTOR_NOT_CONFIGURED"
  | "CONNECTOR_AUTH_REQUIRED"
  | "DOMAIN_NOT_VERIFIED"
  | "FILE_EXCLUDED"
  | "INVALID_FOR_FRAMEWORK"
  | "GRANT_REQUIRED"
  | "INTEGRITY_MISMATCH"
  | "EXECUTABLE_NOT_ALLOWED"
  | "PROHIBITED_OPERATION"
  | "EGRESS_DENIED"
  | "ACCOUNT_SUSPENDED"
  | "SESSION_TERMINATED"
  | "WORKSPACE_QUARANTINED"
  | "PREVIEW_NOT_CONFIGURED"
  | "TERMINAL_NOT_CONFIGURED"
  | "DB_NOT_CONFIGURED"
  | "STUDIO_CANCELLED"
  | "ALERT_PROVIDER_NOT_CONFIGURED"
  | "OUTPUT_BLOCKED"
  | "APPROVAL_REQUIRED"
  | "AGENT_NOT_CONFIGURED"
  | "AGENT_FAILED"
  | "REAUTH_REQUIRED"
  | "PROMPT_NOT_ENTITLED"
  | "PROMPT_VARIABLE_MISSING"
  | "POLICY_DENIED"
  | "TASK_TOKEN_INVALID"
  | "GRAPH_DISABLED"
  | "GUARDRAIL_IMMUTABLE"
  | "GATE2_DISABLED"
  | "PROJECT_NOT_OWNED"
  | "PLAN_NOT_ELIGIBLE"
  | "AUTH_JTI_ALREADY_CONSUMED"
  | "AUTH_JWT_EXPIRED"
  | "AUTH_JWT_INVALID"
  | "AUTH_HMAC_INVALID"
  | "AUTH_HMAC_CLOCK_SKEW"
  | "AUTH_SESSION_INVALID"
  | "AUTH_SESSION_EXPIRED"
  | "PROTOCOL_VERSION_UNSUPPORTED"
  | "MODEL_DISALLOWED"
  | "QUOTA_EXCEEDED"
  | "KILL_SWITCH"
  | "WORKSPACE_SYNC_FAILED"
  | "INTERNAL_ERROR";

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }

  /** Spec alias for HTTP status. */
  get httpStatus(): number {
    return this.status;
  }

  /** Spec alias for the safe, user-facing message. */
  get userMessage(): string {
    return this.message;
  }

  /** Spec alias for structured error metadata. */
  get metadata(): unknown {
    return this.details;
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function errorResponse(error: unknown): Response {
  if (isAppError(error)) {
    const payload = error.toJSON();
    const redirectTo =
      error.details && typeof error.details === "object" && typeof (error.details as { redirectTo?: unknown }).redirectTo === "string"
        ? (error.details as { redirectTo: string }).redirectTo
        : undefined;
    return Response.json(redirectTo ? { ...payload, redirectTo } : payload, { status: error.status });
  }
  const message = error instanceof Error ? error.message : "Unexpected error";
  return Response.json(
    { error: { code: "INTERNAL_ERROR", message: readEnv("NODE_ENV") === "production" ? "Something went wrong." : message } },
    { status: 500 },
  );
}
