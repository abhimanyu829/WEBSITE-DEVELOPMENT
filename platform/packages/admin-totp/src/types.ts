export interface AdminTotpEnrollmentRow {
  id: string;
  email: string;
  clerk_user_id: string;
  totp_secret_ciphertext: string;
  totp_secret_nonce: string;
  totp_secret_key_id: string;
  totp_secret_version: number;
  is_active: boolean;
  is_verified: boolean;
  verified_at: string | null;
  device_fingerprint_hash: string | null;
  device_user_agent_hash: string | null;
  device_registered_at: string | null;
  device_registered_ip: string | null;
  recovery_codes_hashes: string[];
  recovery_codes_remaining: number;
  recovery_last_used_at: string | null;
  setup_failed_attempts?: number;
  enrolled_at: string;
  created_at: string;
  updated_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
}

export interface AdminTotpSessionRow {
  id: string;
  enrollment_id: string;
  email: string;
  session_token_hash: string;
  device_fingerprint_hash: string;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
  last_activity_at: string;
  expires_at: string;
  absolute_expires_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
}

export interface AdminTotpEventRow {
  id?: string | number;
  enrollment_id: string | null;
  email: string | null;
  event_type: AdminTotpEventType;
  ip_address: string | null;
  user_agent: string | null;
  device_fingerprint_hash: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  created_at?: string;
}

export type AdminTotpEventType =
  | "setup_started"
  | "setup_completed"
  | "setup_failed"
  | "verify_success"
  | "verify_failed_code"
  | "verify_failed_device"
  | "verify_failed_replay"
  | "verify_rate_limited"
  | "verify_locked_out"
  | "session_created"
  | "session_refreshed"
  | "session_expired"
  | "session_revoked"
  | "session_invalid_attempt"
  | "recovery_attempted"
  | "recovery_success"
  | "recovery_failed"
  | "enrollment_revoked"
  | "device_re_registered"
  | "used_code_replay_blocked";

export interface AdminTotpRateLimitRow {
  key: string;
  window_start: string;
  count: number;
  locked_until: string | null;
  updated_at: string;
}

export interface AdminTotpUsedCodeRow {
  id?: string;
  enrollment_id: string;
  code_hash: string;
  used_at: string;
  expires_at: string;
}

export interface AdminTotpSession {
  id: string;
  enrollmentId: string;
  email: string;
  deviceFingerprintHash: string;
  createdAt: Date;
  lastActivityAt: Date;
  expiresAt: Date;
  absoluteExpiresAt: Date;
}

export interface SessionCookiePayload {
  rawToken: string;
  session: AdminTotpSession;
}

export interface VerifyResult {
  ok: boolean;
  session?: AdminTotpSession;
  retryAfterSeconds?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
  reason?: "ip_limit" | "email_limit" | "lockout" | "recovery_limit";
}

export interface AdminTotpStatus {
  hasEnrollment: boolean;
  enrollmentEmail: string | null;
  enrollmentForCurrentUser: boolean;
  isActive: boolean;
  deviceRegisteredAt: string | null;
  recoveryCodesRemaining: number;
  activeSessionExpiresAt: string | null;
  encryptionKeyConfigured: boolean;
}
