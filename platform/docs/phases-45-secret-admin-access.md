# Phase 45 — Secret Admin Access

Access-control upgrade layered on top of Phases 1–42 without deleting or removing any admin panel/API/UI. The admin surface stays fully functional for two allowlisted Clerk emails and becomes invisible/unreachable (404) for everyone else.

## Allowlist authority

- Package: `packages/admin-access` (`@getlayers/admin-access`, marked `serverOnly: true`, `sideEffects: false`).
- Hardcoded defaults (always included): `luckypal5002@gmail.com`, `support@abhibhideveloper.tech`.
- `ADMIN_EMAIL_ALLOWLIST` (documented in `.env.example`) can add comma-separated emails; it can never remove the two defaults.
- Emails normalized with `trim().toLowerCase()`; allowlist read fresh on every call.
- No allowlist values are placed in client components, API responses, error messages, or client bundles.

## Server enforcement (authoritative)

1. **Clerk middleware / proxy** (`apps/web/src/proxy.ts`):
   - Matches `/admin`, `/admin/*`, `/api/admin`, `/api/admin/*`.
   - Unauthenticated → audit `unauthenticated` → rewrite to `/404` (not redirect).
   - Authenticated non-allowlisted (even with `platform_admin: true` claims) → audit `middleware_denied` → rewrite to `/404`.
   - Allowlisted → normal request proceeds.
   - No `X-Admin-*` or `WWW-Authenticate` headers are emitted.
2. **Per-route/per-page guard** (defense in depth):
   - Every `/admin/**/page.tsx` and admin layout calls `requirePlatformAdminPage()`.
   - Every `/api/admin/**/route.ts` HTTP handler calls `await requirePlatformAdmin()` at the top.
   - `getAuthContext()` in Clerk mode derives `isPlatformAdmin` solely from `isPlatformAdminEmail(email)` (live Clerk email); DB profile `is_platform_admin` flags and Clerk `platform_admin` claims are ignored. Allowlisted admins receive full permissions/elevation so all existing admin functionality works as before.
   - Denied API access returns JSON 404 (`AppError NOT_FOUND`); denied Server Component access renders the standard 404 page via `notFound()`.
3. **Package guard** (`packages/admin-access/src/guard.ts`):
   - `requirePlatformAdmin()` uses Clerk `auth()` + `currentUser()` primary email, checks allowlist, logs denied/granted attempts, throws `NotFoundError`.
   - Also used directly by `/api/auth/whoami`-equivalent checks and tested with stale `platform_admin` claims.
4. **Frontend visibility (cosmetic)**:
   - `usePlatformAdmin()` fetches `/api/auth/whoami` with `Cache-Control: no-store`; 60 req/min per-user rate limit.
   - `PlatformAdminOnly` returns `null` while loading (no flash) and for non-admin users.
   - Admin links in footer/header/sidebar/topbar/settings/dashboard are wrapped in `PlatformAdminOnly`; the only entry button is the dashboard "Admin panel" button for allowlisted users.
   - Public `/templates` admin shortcut removed from public HTML.
   - `robots.ts` disallows `/admin` + `/api/admin`; `sitemap.ts` excludes admin routes.

## Audit table & retention

- Additive migrations: `4500_admin_access_attempts.sql` + `4501_admin_access_attempts_rls.sql` (mirrored in `supabase/migrations/` and `packages/db/supabase/migrations/`; numbered 4500 because 4400/4401 are the Phase 44 custom provider migrations).
- Table `admin_access_attempts`: `user_id text`, `email text`, `ip inet`, `user_agent text`, `path text`, `method text`, `outcome` check (`granted`,`not_allowlisted`,`unauthenticated`,`middleware_denied`), `created_at`.
- RLS `ENABLE + FORCE`; select policy for platform admins only; service-role server inserts.
- New admin page `/admin/security/admin-access-attempts` lists/filters recent attempts (outcome, attempted email, IP).
- Cleanup: `cleanupAdminAccessAttempts()` deletes rows older than 90 days; worker job `admin-access-attempts-cleanup` → `/api/cron/admin-access-attempts-cleanup`.

## Tests/evidence

See `docs/verification/phase-45-secret-admin-access-evidence.md`.
