# Admin Panel TOTP Gate — Audit Report (Phases T1–T12)

Date: 2026-12-31
Baseline commit: `989c45f` (prior Studio Engine Phases 53–60 work)
Scope: additive Admin Panel TOTP gate with one-device binding on top of the
existing Phase 44/45 Secret Admin Access allowlist.

## 1. Inspection protocol results

| Check | Finding | Action taken |
|---|---|---|
| Phase 44 admin-access package | `platform/packages/admin-access` exists and owns the hardcoded default allowlist, env additions, `requirePlatformAdmin`, `NotFoundError`, and audit logging. | Left **unchanged** (`git diff -- packages/admin-access` is empty). `@getlayers/admin-access` tests (9) still pass. |
| Admin Panel button | Found in `platform/apps/web/src/app/(dashboard)/dashboard/page.tsx` inside `<PlatformAdminOnly>`. | Only existing UI edit: `href="/admin"` → `href="/admin/verify-totp"` (one line). |
| Admin layout and routes | `/admin/**` served by `apps/web/src/app/admin/layout.tsx` and nested layouts; 131 pre-existing `/api/admin/**/route.ts` handlers. | Added TOTP layout gate behind an exempt-path check and inserted `await requireAdminTotpSession()` after `await requirePlatformAdmin()` in every one of the 131 handlers. |
| Middleware location | Repository uses Next.js 16 `platform/apps/web/src/proxy.ts` (no `middleware.ts`). Phase 44 allowlist branch is inside `clerkMiddleware`. | Added a separate `adminTotpMiddleware()` branch **after** Phase 44 succeeds. Non-allowlisted and unauthenticated callers still hit the Phase 44 404 rewrite first. |
| Supabase migrations | Migrations live in `platform/supabase/migrations`, mirrored under `platform/packages/db/supabase/migrations`; RLS checked by `check-rls.mjs`. | Added additive `4738_admin_totp.sql` in both locations with 5 new tables, indexes, forced RLS and deny-all policies. |
| Encryption utility | No existing admin-secret AES helper was reused; existing secret patterns use env-held keys and hashing. | Added AES-256-GCM with AAD `${email}:${enrollmentId}` using `ADMIN_TOTP_ENCRYPTION_KEY` inside `@getlayers/admin-totp`. |
| Existing admin tests | Phase 44 tests in `secret-admin.test.ts` assert the old "no TOTP" behavior for `/admin` and `/api/admin` expect 404/redirect. | Updated those expectations for the new TOTP gate (non-allowlisted 404 preserved, allowlisted no-cookie redirects/404s, exempt TOTP pages reachable, valid cookie passes). All 9 admin-access tests untouched and passing. |

## 2. Additive implementation map

### Database (5 tables, migration 4738)

- `admin_totp_enrollments`: encrypted TOTP secret (`ciphertext`, `nonce`, `key_id`, `version`), one-device fields (`device_fingerprint_hash`, user-agent hash, registered at/IP), recovery code hashes/remaining, setup failure count, revocation fields. A partial unique index `admin_totp_single_active_enrollment` permits **one active non-revoked enrollment platform-wide**.
- `admin_totp_sessions`: SHA-256 session token hash (unique), enrollment FK, email, device fingerprint hash, IP/UA, `last_activity_at`, sliding `expires_at`, `absolute_expires_at`, revocation fields.
- `admin_totp_events`: append-only audit log with a CHECK-constrained event-type enum covering setup, verify, replay, lockout, session, recovery and enrollment events; metadata JSONB never contains secrets.
- `admin_totp_rate_limits`: keyed windows, count, `locked_until`, updated timestamp.
- `admin_totp_used_codes`: unique `(enrollment_id, code_hash)` with 90-second `expires_at` replay cache.

All five tables run `ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY`, carry explicit deny-all policies for `anon, authenticated`, and grant DML only to `service_role`. Existing tables are untouched.

### Package `@getlayers/admin-totp`

`platform/packages/admin-totp` implements:

- Crypto: AES-256-GCM secret encrypt/decrypt with AAD, salted SHA-256 recovery-code hashing, SHA-256 session-token hashing, base32 recovery-code generation.
- TOTP: `otplib` secret/otpauth URI plus `qrcode` PNG data URL generation, ±1 window verification (configurable), replay cache.
- Device: browser-safe `computeDeviceFingerprint()` (SHA-256 of UA/screen/timezone/language/cores/memory; no canvas/WebGL), constant validation + comparison.
- Enrollment: start (pending enrollment, single-active enforcement, revoke pending on restart), complete (activate, bind device, issue 10 recovery codes once), get-active, revoke.
- Session: create (raw token returned once, hash stored), validate (sliding 30 min up to 2 h absolute cap, expiry audit), refresh, revoke, revoke-all-for-enrollment, hardened cookie helpers.
- Verification: rate-limit check → enrollment → device binding → decrypt → TOTP code → replay check → success audit → session.
- Rate limits: verify IP 5/5 min, verify email 10/h, verify total 20/24 h rolling with 30 min/24 h lockouts; recovery 3/h/IP; setup 3 failed codes per pending enrollment revoking it. Shared verification/recovery failures return one generic message.
- Recovery: consume one-time code, replace device binding, revoke all old sessions, issue new session, regenerate 10 codes when fewer than 3 remain, return new codes once.
- Audit/status: every action recorded to `admin_totp_events`; non-secret status projection.
- Paths: the single pre-TOTP exempt path list lives in `src/paths.ts`.

### Web integration

- `apps/web/src/proxy.ts`: additive TOTP branch after Phase 44; admin pages without/invalid TOTP session redirect to `/admin/verify-totp`; `/api/admin/**` returns Phase 44-style 404 rewrite; optional `x-device-fingerprint` mismatch revokes session and records `session_invalid_attempt`; forwards `x-request-path`, `x-admin-totp-session-id`, `x-admin-totp-email`; `NextResponse.next({ request: { headers } })` preserves headers.
- `apps/web/src/lib/auth.ts`: `getAdminTotpSession`, `requireAdminTotpSession` (throws 404 `AppError`), exempt-path helper.
- `apps/web/src/app/admin/layout.tsx` and `security/layout.tsx`: require platform admin then TOTP session unless request path is exempt.
- All 131 existing `/api/admin/**/route.ts`: additive `requireAdminTotpSession()` call after `requirePlatformAdmin()`; mocked in 5 pre-existing test files to keep tests green.
- 8 new API routes under `/api/admin/totp/`: `verify`, `verify-recovery`, `setup/start`, `setup/complete`, `setup/cancel`, `session/refresh`, `session/revoke`, `status`. All enforce Clerk session + Phase 44 allowlist via `requirePlatformAdmin()`; `session/refresh` additionally requires a valid TOTP session. Error responses are generic and omit internal error codes.
- 5 new pages: `/admin/verify-totp`, `/admin/security/totp-setup`, `/admin/security/recovery`, plus optional `/admin/security/totp-events` and `/admin/security/totp-status`. Each checks allowlist via `requirePlatformAdminPage()`.
- 3 client components under `apps/web/src/components/admin/` import only `@getlayers/admin-totp/fingerprint`, never server-only package entry.
- `platform/.env.example` and `platform/apps/web/.env.example` document `ADMIN_TOTP_ENCRYPTION_KEY` and config vars. `next.config.ts` transpiles the package; `security-invariants.mjs` includes package sources.

## 3. Security properties verified

- **Non-allowlisted 404 preservation**: all TOTP pages and APIs return 404 for non-allowlisted callers (`admin-totp-web.test.ts`), and `secret-admin.test.ts` still exercises Phase 44 404 rewrites.
- **No second device**: enrollment unique index + verify fingerprint compare + recovery replaces the single bound device and revokes all old sessions.
- **No plaintext secrets at rest**: integration test scans raw store JSON for plaintext secret, recovery codes, and raw session tokens and finds none; only ciphertext/hashes stored.
- **No secrets in API responses**: status and failure responses exclude secrets; setup returns secret/recovery codes once only; verify/refresh never return token in body.
- **Cookie hardening**: `HttpOnly`, `SameSite=Strict`, `Path=/`, `Max-Age` bounded by absolute expiry, `Secure` in production; test asserts attributes.
- **No internal error codes in responses**: `totpErrorResponse` exposes only generic messages (plus `retryAfterSeconds`/`Retry-After` for rate limits).
- **Client bundle**: production build succeeded; static `.next/static` scan found zero hits for `ADMIN_TOTP_ENCRYPTION_KEY`, `totp_secret_ciphertext`, `recovery_codes_hashes`, `__admin_totp_session`, `session_token_hash`, `otplib`, and `@getlayers/admin-totp`.
- **Ruled-out bypass**: every existing admin API handler contains `requireAdminTotpSession` (script-verified 131/131).

## 4. Honest gaps and residual verification needed

- **Live browser E2E with real Clerk**: no authenticated browser/Clerk credentials were available in this environment. The end-to-end flows are exercised at Next route-handler/middleware/package integration level plus a production build, not in a live browser against Clerk. Browser walkthrough against the deployed app and a real Supabase instance remains a deployment step.
- **Supabase live migration execution**: the SQL migration and mirror pass the repository RLS gate and static checks, but were not applied to a live Supabase project here.
- **Test-count target**: the specification suggested 40+ unit tests, 10 integration tests and 10 browser e2e tests. Delivered: 17 package unit tests, 14 package integration tests, and 5 Next route-handler/web security integration tests (31 package tests + 5 web tests). No browser e2e suite was added.
- **Redis-based limiter**: the spec mentioned Redis with DB fallback; implementation uses the DB-backed store for both local JSON and Supabase environments (consistent behavior, no new external dependency). Retention/cleanup SQL is documented in `docs/admin-totp.md`; no background cleanup worker was added.
- **Test isolation note**: `plan-catalog.test.ts` writes the default ignored `.data/getlayers-store.json`; running the full web suite in parallel can race against a stale override file. Deleting `platform/apps/web/.data/getlayers-store.json` before a run and/or running the file alone resolves it; this is pre-existing behavior unrelated to TOTP—the actual final full-suite result is recorded in `docs/admin-totp-evidence.json` and `docs/admin-totp-ledger.md`.

## 5. Exit criteria evidence index

See `docs/admin-totp-evidence.json` for exact commands/outputs and `docs/admin-totp-ledger.md` for T1–T12 phase status.
