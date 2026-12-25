# Phase 45 — Secret Admin Access Evidence

## New/updated coverage

- `packages/admin-access/src/__tests__/admin-access.test.ts` (9 tests):
  - defaults returned when env unset; env adds/lowercases/trims/dedupes without removing defaults
  - `isPlatformAdminEmail` allowlist + null/empty/case/whitespace handling
  - guard throws `NotFoundError` (404) for unauthenticated / non-allowlisted, ignores stale `platform_admin` claim, returns context for allowlisted, logs all outcomes, never logs the allowlist itself
  - audit metadata extraction (IP from `x-forwarded-for`, user-agent, method) and all four outcomes
  - audit write failure is best-effort and does not turn denial into 500
- `apps/web/src/features/__tests__/secret-admin.test.ts` (9 tests):
  - Clerk-mode `getAuthContext` ignores legacy DB `is_platform_admin` flag + `platform_admin` claim for non-allowlisted emails; `requirePlatformAdmin` returns 404
  - both hardcoded emails get full admin/elevated permissions and granted audit rows
  - env-added email works; defaults remain
  - `/api/admin/users` returns 404 for non-allowlisted and 200 for allowlisted
  - proxy rewrites `/admin` and `/api/admin/users` to `/404` with no redirect/`WWW-Authenticate` for unauthenticated and non-allowlisted users; allowlisted passes; public pages unaffected; attempts logged (`unauthenticated`, `middleware_denied`)
  - `/api/auth/whoami` returns `{isPlatformAdmin,userId}`, `Cache-Control: no-store`, no email/allowlist leakage
  - cleanup removes attempts older than 90 days and keeps recent
  - `robots()` disallows `/admin`, `/admin/`, `/api/admin`, `/api/admin/`; `sitemap()` excludes admin
  - static gate confirms all admin pages/layouts and all admin API handlers carry `requirePlatformAdmin`, and no `"use client"` file imports `@getlayers/admin-access` or contains allowlist emails
- `auth-strict.test.ts` updated for the new rule: unauthenticated `/admin` → 404 rewrite (no redirect) while other protected routes keep sign-in redirect.

## Gates run

| Check | Result |
| --- | --- |
| `pnpm --filter @getlayers/admin-access test` | 9/9 passed |
| `pnpm --filter @getlayers/web test -- src/features/__tests__/secret-admin.test.ts` | 9/9 passed |
| `pnpm test` | 65/65 tasks successful; web 30 files / 148 tests passed |
| `pnpm check-types` | 34/34 tasks successful |
| `pnpm lint` | 34/34 tasks successful |
| `ALLOW_DEMO_MODE=true pnpm build:web` | Compiled successfully; static generation 14/14; new routes compiled |
| `node scripts/security-invariants.mjs` | passed: 694 source files checked, env isolation + zero-any + RLS ENABLE/FORCE gates green |
| `node packages/db/scripts/check-rls.mjs` | 268 public tables ENABLE+FORCE |
| `node scripts/check-destructive-sql.mjs` | passed: 106 migration files scanned |
| migration mirror parity | 4500/4501 mirrored hashes identical |
| client bundle scan (`apps/web/.next/static`) | no allowlist emails found |

## Runtime check on localhost

With Clerk configured from `.env.local`:
- `GET /admin` (unauthenticated) → **404**
- `GET /api/admin/users` (unauthenticated) → **404**
- `GET /api/auth/whoami` (unauthenticated) → `200 {"isPlatformAdmin":false,"userId":null}`
- `GET /templates` public HTML contains no `/admin` reference
- `GET /sign-in` and public pages remain 200

## Live Clerk E2E note

Signing in as `luckypal5002@gmail.com` / `support@abhibhideveloper.tech` requires interactive Clerk credentials and is covered by server-side guard/middleware unit+integration tests with mocked Clerk context. The two allowlist emails are not present in any `"use client"` file or API response.
