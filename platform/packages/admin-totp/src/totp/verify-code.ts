import { authenticator } from "otplib";
import { TotpError } from "../errors";

export interface VerifyCodeOptions {
  window?: number;
  period?: number;
  digits?: number;
  /** Test/clock injection: epoch milliseconds. */
  epoch?: number;
}

export function verifyCode(secret: string, code: string, opts: VerifyCodeOptions = {}): boolean {
  const digits = opts.digits ?? 6;
  const period = opts.period ?? 30;
  const window = opts.window ?? 1;
  if (typeof code !== "string" || !new RegExp(`^\\d{${digits}}$`).test(code)) {
    throw new TotpError("INVALID_FORMAT", "Verification code must be numeric.");
  }
  if (typeof secret !== "string" || secret.trim().length === 0) {
    throw new TotpError("INVALID_FORMAT", "Authenticator secret is invalid.");
  }
  const instance = authenticator.clone({
    digits,
    step: period,
    window,
    ...(opts.epoch !== undefined ? { epoch: opts.epoch } : {}),
  });
  try {
    return instance.check(code, secret);
  } catch {
    return false;
  }
}

/** Helper used by tests and setup previews to generate a code for a given instant. */
export function generateCodeForSecret(secret: string, opts: { period?: number; digits?: number; epoch?: number } = {}): string {
  const instance = authenticator.clone({
    digits: opts.digits ?? 6,
    step: opts.period ?? 30,
    ...(opts.epoch !== undefined ? { epoch: opts.epoch } : {}),
  });
  return instance.generate(secret);
}
