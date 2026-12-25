## What changed

<!-- One paragraph. Link the phase / issue. -->

## Phase checklist (delete what does not apply)

- [ ] No user-facing UI design changes (unless explicitly scoped)
- [ ] Existing routes, features and seeded demo data preserved
- [ ] Package boundaries respected (`pnpm lint` includes boundary rules)
- [ ] `pnpm check-types` passes
- [ ] `pnpm test` passes
- [ ] `pnpm build` passes (with `ALLOW_DEMO_MODE=true` for demo builds)
- [ ] New env vars documented in `.env.example` and validated in `env.ts`
- [ ] New tables have explicit RLS enabled in the same migration (`pnpm --filter @getlayers/db check-rls`)
- [ ] No secrets, tokens, `.env` files or user PII in logs/screenshots

## Preview / rollout notes

<!-- Preview URLs, migration dry-run result, rollback plan if applicable. -->
