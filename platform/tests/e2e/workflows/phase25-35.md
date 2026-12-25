# Phase 35 workflow coverage

End-to-end workflows for Phases 25-35 are covered by:

- `apps/web/src/features/__tests__/phase25-35.test.ts` (service/API-level workflows: session
  lifecycle, 26-step agent run, source broker exclusion, changeset validation, Level 3/4
  approval, rollback, session grants, preview ticket checks, red alert outbox, kill switch,
  account suspension, workspace quarantine, break-glass).
- `apps/web/e2e/phase25-35.spec.ts` (browser + HTTP workflows against the built app: Studio
  routes, Admin Security Operations Centre routes, task execution and kill switch SLA,
  suspended account blocking with resume cleanup).
- `tests/security/adversarial-fixtures.md` plus package tests under
  `packages/{context-security,skills,agent-terminal,tool-gateway,preview-stream,threat-detection,emergency-control,agent-runtime}/src/__tests__/`.

External dependency paths (remote terminal runtime, isolated preview stream provider,
external AI model provider, transactional alert email webhook, live Clerk/Supabase providers)
fail closed when unconfigured and are documented in `docs/verification/phase-25-35-evidence.md`.
