# Admin Panel TOTP Gate — Setup, Recovery & Threat Model

This document is the operator guide for the additive Admin Panel TOTP gate
(Phases T1-T12). It sits on top of Phase 44/45 Secret Admin Access and does
not weaken the email allowlist or the 404 surface for non-allowlisted users.

## 1. Guarantees

- Only the two existing allowlisted admin emails (plus `ADMIN_EMAIL_ALLOWLIST`
  additions) can reach the TOTP setup/verify pages at all. Everyone else gets
  the standard 404, including every `/api/admin/totp/*` route.
- TOTP is required for every existing `/admin/**` page and `/api/admin/**`
  handler. The pre-TOTP pages are only `/admin/verify-totp`,
  `/admin/security/totp-setup`, `/admin/security/recovery` and
  `/api/admin/totp/**`.
- One active enrollment and one bound device exist platform-wide. A second
  device can only gain access by consuming a one-time recovery code, which
  replaces the bound device and revokes all old sessions.
- TOTP secrets are encrypted at rest with AES-256-GCM using
  `ADMIN_TOTP_ENCRYPTION_KEY` and AAD `${email}:${enrollmentId}`. Recovery codes
  are stored only as salted SHA-256 hashes. Session tokens are stored only as
  SHA-256 hashes.
- Session cookie `__admin_totp_session` is an opaque 256-bit random token with
  `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` in production, and
  `Max-Age` bounded by the 2-hour absolute session cap.
- All verification failures return the same generic message and no internal
  error code. HTTP status codes still distinguish rate limiting (429) and
  validation (400) as required by the UI.

## 2. Environment configuration

Set these in the deployment environment (both `.env.example` files contain
the same template section):

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `ADMIN_TOTP_ENCRYPTION_KEY` | yes | — | 32-byte key, base64 (`openssl rand -base64 32`) or 64-char hex. Presence checked only; value is never returned. |
| `ADMIN_TOTP_ENCRYPTION_KEY_ID` | no | `v1` | Key identifier stored with each ciphertext. |
| `ADMIN_TOTP_ISSUER` | no | `abhibhideveloper` | Issuer shown in authenticator apps / otpauth URI. |
| `ADMIN_TOTP_WINDOW` | no | `1` | Allowed ± steps of clock drift (clamped 0..2). |
| `ADMIN_TOTP_PERIOD` | no | `30` | TOTP period in seconds. |
| `ADMIN_TOTP_DIGITS` | no | `6` | TOTP code digits. |
| `ADMIN_TOTP_SESSION_SLIDING_MINUTES` | no | `30` | Idle sliding TTL. Extended on each valid admin request / explicit refresh. |
| `ADMIN_TOTP_SESSION_ABSOLUTE_MINUTES` | no | `120` | Hard session cap from creation. Never extended. |
| `ADMIN_TOTP_MAX_ATTEMPTS_PER_5MIN_IP` | no | `5` | Failed verify attempts per IP per 5 minutes; then lockout. |
| `ADMIN_TOTP_MAX_ATTEMPTS_PER_HOUR_EMAIL` | no | `10` | Failed verify attempts per email per hour; then lockout. |
| `ADMIN_TOTP_MAX_TOTAL_ATTEMPTS_LOCKOUT` | no | `20` | Failed verify attempts per email per rolling 24h; then 24h lockout. |
| `ADMIN_TOTP_LOCKOUT_MINUTES` | no | `30` | Lockout duration for IP/email limits. |

Without a valid 32-byte key, setup/enrollment fails closed with HTTP 503 and
the status page reports `Encryption key configured: no`.

## 3. Setup guide (first-time enrollment)

1. Sign in as an allowlisted admin and open the dashboard. Click **Admin
   panel** (its only change is the href `/admin/verify-totp`).
2. Because no active enrollment exists, `/admin/verify-totp` redirects to
   `/admin/security/totp-setup`.
3. On **Continue**, `POST /api/admin/totp/setup/start` creates a pending
   enrollment, generates a 20-byte base32 secret, an otpauth URI, a server
   rendered PNG QR data URL, and 10 recovery codes. This is the only time the
   secret and recovery codes are returned by the API.
4. Scan the QR code (or enter the displayed secret manually in an
   authenticator app) and enter the first 6-digit code.
   `POST /api/admin/totp/setup/complete` verifies it (±1 window), activates
   the enrollment, binds the current device fingerprint, sets the session
   cookie, and redirects to `/admin`.
5. The mandatory modal shows the 10 recovery codes once. Copy/save them, tick
   the acknowledgment box, and click **Complete Setup**.
6. You land on `/admin` and all existing admin pages/APIs work unchanged.

Setup failure handling: three failed setup codes revoke the pending
enrollment (`setup_failed_limit`); restart setup from step 2. Starting setup
again revokes any previous pending enrollment (`setup_restarted`).

## 4. Verification and sessions

- Returning admins without a valid session are redirected from `/admin/**` to
  `/admin/verify-totp`. `/api/admin/**` returns the standard 404 shape until
  TOTP succeeds (so the admin API surface is not revealed).
- The verify page accepts 6 digits with auto-advance/paste, computes the
  client device fingerprint `SHA-256(UA|screen|timezone|language|cores|memory)`,
  and submits `POST /api/admin/totp/verify` with `{ code, deviceFingerprint }`.
- A valid code from a different device is rejected with the same generic
  error as a wrong code (`device_fingerprint_mismatch` is recorded in audit).
- A code can be used once per enrollment for 90 seconds (covers the 30s period
  and ±1 drift window). Replays are rejected with the generic error and logged.
- The server extends the sliding expiry on each valid admin request (and
  `POST /api/admin/totp/session/refresh` is available for explicit refresh).
  The absolute expiry is fixed at creation and capped by the cookie `Max-Age`.
- `POST /api/admin/totp/session/revoke` revokes the session and clears the
  cookie for an "log out of admin" action.
- The middleware also checks `x-device-fingerprint` when present; a mismatch
  revokes the session immediately.

## 5. Recovery guide

1. Open `/admin/security/recovery` from the verify page link.
   (Must already be an allowlisted signed-in admin.)
2. Enter one unused recovery code formatted `XXXX-XXXX`.
   `POST /api/admin/totp/verify-recovery` checks the salted hash.
3. On success the code is consumed, the single device binding is replaced
   with the current device fingerprint, all previous sessions are revoked,
   and a new session cookie is issued. The old device immediately loses access.
4. If fewer than 3 recovery codes remain, 10 new codes are generated and shown
   once in the response/UI; the old remaining codes are invalidated.
5. If 0 codes remain and the device is lost, there is no self-service path.
   The platform owner must perform a database-assisted reset (see Operations).

Recovery attempts are limited to 3 per IP per hour (1-hour lockout). The
generic failure message is identical for invalid code, invalid fingerprint,
missing enrollment, and exhausted codes.

## 6. Rate limits and lockout behavior

| Action | Limit | Window | Lockout / result |
|---|---|---|---|
| Verify by IP | 5 failed attempts | 5 minutes | 30-minute lockout for that IP key |
| Verify by email | 10 failed attempts | 1 hour | 30-minute lockout for that email key |
| Verify total | 20 failed attempts | 24 hours rolling | 24-hour global email lockout |
| Recovery by IP | 3 failed attempts | 1 hour | 1-hour lockout |
| Setup | 3 failed codes | per pending enrollment | pending enrollment revoked; setup lock row 10 minutes |

- Rate limits apply to allowlisted admins too; there is no unlock endpoint.
- Lockout applies before enrollment/device/code checks and returns HTTP 429
  with `Retry-After`. Recovery also respects the global email lockout.
- The limiter is stored in `admin_totp_rate_limits` (DB-backed, works with
  both the local JSON store and Supabase). See "Known limitations" for the
  Redis note.

## 7. Threat model (T1-T12)

| # | Threat | Mitigation |
|---|---|---|
| T1 | Stolen Clerk session (allowlisted email) | Clerk session alone cannot open admin; TOTP cookie, device fingerprint, TOTP code, and server-side session validation are required. `/api/admin/**` is gated in middleware and again in `requireAdminTotpSession()` on every handler. |
| T2 | Compromised email account | Same as T1; email compromise does not yield the authenticator secret, bound device, or recovery codes. |
| T3 | Session replay from a different device | Session row stores the device fingerprint hash; middleware rejects/revokes on `x-device-fingerprint` mismatch. Verify API rejects mismatched fingerprint before code check. |
| T4 | Brute-force TOTP codes | Rate limits (5/IP/5m, 10/email/h, 20/24h lockout), generic errors, 30-minute/24-hour lockouts, audit events on every failure. Allowlisted users cannot bypass. |
| T5 | TOTP secret exfiltration from database | Secret stored AES-256-GCM encrypted with AAD binding email+enrollmentId; key only in env/KMS-style secret channel. DB/migration RLS force-enabled and deny-all policies for client roles. No plaintext secret is persisted, logged, or returned after setup. |
| T6 | Recovery code guessing | 10 codes, 8 chars from unambiguous base32, salted SHA-256 per code, 3/hour/IP limiter, one-time consumption, generic errors, regeneration below 3 codes. |
| T7 | Cross-device lateral movement | Single active enrollment unique partial index, verification fingerprint compare, recovery overwrites the single device binding and revokes all old sessions. |
| T8 | Admin panel bypass via direct API | Middleware hides `/api/admin/**` with 404 until TOTP; every existing admin route additionally calls `requireAdminTotpSession()` after `requirePlatformAdmin()`. Non-allowlisted callers still receive 404 before TOTP logic. |
| T9 | TOTP replay | `admin_totp_used_codes` stores `SHA-256(enrollmentId:code)` with 90s TTL; second use rejected and logged. |
| T10 | Clock skew manipulation | Client clock is never trusted; server validates with ±1 step (`ADMIN_TOTP_WINDOW=1`, 30s) and timestamps all session/rate-limit checks server-side. |
| T11 | Malicious admin deep-link from external site | Admin pages require Clerk auth + allowlist + TOTP session; no auth token is accepted via URL. Cookie is `SameSite=Strict`, so cross-site navigation does not carry the TOTP session; unauthenticated/unsigned requests are redirected or 404ed. |
| T12 | Session cookie theft | HttpOnly + SameSite=Strict + Secure (prod), same-origin only, session token stored hashed server-side, absolute 2h cap, per-session revocation, device header binding, and `session_revoked`/`session_invalid_attempt` audit events. |

## 8. Audit trail and admin visibility

Every action writes to `admin_totp_events`: setup start/complete/failure,
verify success/failure (code, device, replay), rate limit/lockout, session
created/refreshed/expired/revoked/invalid, recovery attempted/success/failed,
enrollment revoked, device re-registered, replay blocked. Events contain
email, enrollment id, event type, IP, user agent, device fingerprint hash,
reason, metadata, timestamp — never secrets, recovery codes, session tokens,
or cookie values.

- `/admin/security/totp-events` lists events with filters (event type, email,
  date range) and highlights suspicious `verify_failed_device` /
  `verify_failed_replay` rows.
- `/admin/security/totp-status` shows non-secret enrollment status, registered
  device date, recovery remaining, active session absolute expiry, and
  encryption-key presence (`yes`/`no` only).

## 9. Operations and database-assisted reset

Prefer application APIs for normal operations. For emergency recovery when
all codes are lost or to clear a lockout, a platform owner with database
access can run (adjust identifiers cautiously; take a backup first):

```sql
-- Inspect the single active enrollment
select id, email, is_active, is_verified, device_registered_at,
       recovery_codes_remaining, revoked_at, revoked_reason
from public.admin_totp_enrollments;

-- Emergency disable TOTP enrollment (forces re-enrollment after allowlist)
update public.admin_totp_enrollments
set is_active = false, revoked_at = now(), revoked_reason = 'owner_emergency_reset'
where id = '<enrollment-uuid>';

-- Clear a lockout for an admin email
delete from public.admin_totp_rate_limits
where key in ('lockout:email:<email-lowercased>',
              'verify:email:<email-lowercased>',
              'verify:total:<email-lowercased>');

-- Optional retention maintenance (run via your scheduler or manually)
delete from public.admin_totp_events    where created_at < now() - interval '90 days';
delete from public.admin_totp_sessions  where revoked_at is not null and revoked_at < now() - interval '7 days';
delete from public.admin_totp_rate_limits where updated_at < now() - interval '24 hours';
delete from public.admin_totp_used_codes where expires_at < now();
```

Changing `ADMIN_TOTP_ENCRYPTION_KEY` without re-encrypting existing
ciphertext makes existing enrollments unreadable (fail closed); revoke/reset
the enrollment and re-enroll. There is no key-rotation UI in this phase.

## 10. API reference

| Method | Route | Auth | Notes |
|---|---|---|---|
| POST | `/api/admin/totp/verify` | allowlist | `{ code, deviceFingerprint }`; sets session cookie on success |
| POST | `/api/admin/totp/verify-recovery` | allowlist | `{ recoveryCode, newDeviceFingerprint }`; re-binds device; optional `newRecoveryCodes` once |
| POST | `/api/admin/totp/setup/start` | allowlist | `{}`; 409 if active enrollment exists; returns setup material once |
| POST | `/api/admin/totp/setup/complete` | allowlist | `{ enrollmentId, code, deviceFingerprint, userAgent? }`; sets cookie |
| POST | `/api/admin/totp/setup/cancel` | allowlist | `{ enrollmentId }`; revokes pending enrollment |
| POST | `/api/admin/totp/session/refresh` | allowlist + TOTP session | extends sliding expiry bounded by absolute cap |
| POST | `/api/admin/totp/session/revoke` | allowlist | revokes current session cookie |
| GET | `/api/admin/totp/status` | allowlist | non-secret status fields |

All TOTP routes require Clerk session (or explicit local demo mode when
configured), the Phase 44 allowlist, and `requirePlatformAdmin()`. Non-allowlisted
callers get the same 404 used by the rest of `/admin/**` and `/api/admin/**`.

## 11. Verification commands

```powershell
corepack pnpm --filter @getlayers/admin-totp test
corepack pnpm --filter @getlayers/admin-totp check-types
corepack pnpm --filter @getlayers/admin-totp lint
corepack pnpm --filter @getlayers/web test
corepack pnpm --filter @getlayers/web check-types
corepack pnpm --filter @getlayers/web lint
corepack pnpm --filter @getlayers/admin-access test
corepack pnpm --filter @getlayers/db test
node platform/scripts/security-invariants.mjs
node platform/packages/db/scripts/check-rls.mjs
$env:ALLOW_DEMO_MODE='true'; corepack pnpm --filter @getlayers/web build
```

See `docs/admin-totp-audit.md`, `docs/admin-totp-ledger.md` and
`docs/admin-totp-evidence.json` for the recorded evidence and exit-criteria
mapping.

## 12. Known limitations / deliberate scope notes

- The rate limiter is DB-backed (`admin_totp_rate_limits`) with the same
  limits/lockouts required by the spec. It does not require Upstash/Redis;
  this avoids adding a new external dependency while keeping consistent
  behavior across local JSON and Supabase stores.
- Retention windows from the spec are documented with maintenance SQL above,
  but no recurring cleanup worker was added in this additive phase. Used
  codes expire logically after 90 seconds and can be pruned with
  `pruneUsedCodes()`.
- The optional `/admin/security/totp-status` page is intentionally read-only;
  session revocation is available via the revoke API and emergency enrollment
  reset is documented as owner DB intervention. It shows no secret values.
- Browser/device fingerprinting is a browser-signal binding plus server-side
  session validation, not a hardware attestation; a copied browser profile on
  another machine is additionally constrained by TOTP, HttpOnly Cookie, and
  recovery-code-only device changes.
- Verification evidence is automated unit/integration/security tests plus a
  production build and static client-bundle scan; no live browser screenshot
  was captured in this environment.
