# Google + GitHub authentication and strict dashboard gate

## Login / signup panel

`/sign-in` and `/sign-up` render dedicated **Continue with Google** and
**Continue with GitHub** buttons (`apps/web/src/components/auth/SocialAuthButtons.tsx`)
above the Clerk email/password form. Both buttons use Clerk's OAuth redirect flow
(`oauth_google`, `oauth_github`) and complete at `/sso-callback`
(`apps/web/src/app/(auth)/sso-callback/page.tsx` using
`<AuthenticateWithRedirectCallback />`), then redirect to the intended internal
dashboard/studio path (`redirect_url`, sanitized against open redirects).

## Clerk configuration required for live OAuth

1. Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and
   `CLERK_WEBHOOK_SIGNING_SECRET` in `.env`.
2. In Clerk Dashboard → **User & Authentication → Social connections**, enable
   **Google** and **GitHub** and add the provider OAuth credentials.
3. Use the Clerk OAuth callback URL shown in the Clerk Dashboard as the authorized
   redirect URI in Google Cloud Console / GitHub OAuth App settings.
4. Redirect URLs after sign-in/sign-up are `/dashboard` (or the validated
   `redirect_url` query parameter).

If Clerk keys are missing, the sign-in and sign-up panels explain the required
configuration and do **not** offer an anonymous demo entry.

## Strict authentication gate: no dashboard entry without login

- `apps/web/src/proxy.ts` runs before every request. For `/dashboard`, `/admin`,
  `/studio`, `/projects` and `/onboarding` paths it requires a real Clerk
  `userId`; otherwise it redirects to `/sign-in?redirect_url=<original path>`.
- When Clerk is not configured, those paths are also unconditionally redirected
  to `/sign-in`; there is no local demo bypass.
- Defense in depth: `apps/web/src/lib/auth.ts` exposes
  `requireStrictAuthContext()` (never falls back to the demo workspace when Clerk
  is absent) and the dashboard layout, admin layout, studio guard and onboarding
  page use it.
- Public pages (`/`, `/templates`, `/pricing`, `/status`, `/sites/*`, docs, health)
  remain accessible.

## Verification

`apps/web/src/lib/__tests__/auth-strict.test.ts` verifies provider config,
protected route matching, open-redirect sanitization and that strict auth rejects
demo fallback when Clerk is not configured.
