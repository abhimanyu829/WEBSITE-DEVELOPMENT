# Phases 25-35 verification evidence

Captured on the local development machine on 2026-12-22/23 in demo mode
(`ALLOW_DEMO_MODE=true`, `NEXT_PUBLIC_APP_URL=http://localhost:3000`).
External providers were intentionally unconfigured, proving fail-closed behaviour.

## Commands and results

| Gate | Command | Result |
| --- | --- | --- |
| Typecheck | `pnpm check-types` | 22/22 tasks successful |
| Lint | `pnpm lint` | 22/22 tasks successful (`--max-warnings=0`) |
| Unit/integration | `pnpm test` | 41/41 tasks successful; web 20 files / 68 tests (28 existing + 12 Phase 25-35 + 9 completion + 19 `tests/security` & `tests/e2e/workflows` specs); 8 new package suites (39 tests) |
| Build | `ALLOW_DEMO_MODE=true pnpm build` | 22/22 tasks successful; all Studio + `/admin/security/*` + `/admin/agents/*` + `/admin/models/routing` routes compiled dynamic |
| Playwright E2E | `pnpm --filter @getlayers/web test:e2e` | 14/14 pass (7 smoke, 4 Phase 14-24, 3 Phase 25-35) |
| Security invariants | `node scripts/security-invariants.mjs` | 482 source files, env isolation + zero-any + RLS ENABLE/FORCE green (215 tables) |
| Destructive SQL gate | `node scripts/check-destructive-sql.mjs` | 72 migration files scanned, green |
| Root static site | manual read-only check | `../index.html` and `../assets/` untouched |

## Requirement → test evidence

| Requirement | Evidence |
| --- | --- |
| Session lifecycle + server-side state validation | `phase25-35.test.ts` session test; `agent-runtime.test.ts` state-machine test; `sessions.ts` reconnect returns ACTIVE without invalid self-transition |
| 26-step agent task, no raw source, source request refusal, timeout/retry safety | `phase25-35.test.ts` contact form + login + raw-source + blocked exfil tests; `phase25-35.spec.ts` `/api/health` task; `agent-runtime.test.ts` classifier, sanitizer, context resolver |
| Manifest/broker/validation/approval/rollback | `phase25-35.test.ts` broker exclusion (`.env`), secret validation failure, project-structure failure, Level 4 admin-only approval, rollback creates new changeset; package `agent-runtime.test.ts` framework command validation |
| Terminal structured-only, policy precedence, egress, redaction, runtime fail-closed | `agent-terminal.test.ts` (7 tests incl fake runtime output redaction, timeout, approval); `phase25-35.test.ts` shell string rejection, dangerous `bash` deny, `curl` deny, `TERMINAL_NOT_CONFIGURED` |
| Preview opaque stream, ticket binding/expiry/input/viewport | `preview-stream.test.ts` (3 tests); `phase25-35.test.ts` persisted ticket validation + closed session; `phase25-35.spec.ts` configuration notice in UI |
| Tool gateway + session grants + pending skills non-executable + integrity | `tool-gateway.test.ts` (4 tests); `phase25-35.test.ts` connector/MCP grants, revoke on terminate, pending skill non-executable, approve/reject, session assignment |
| Threat detection/risk/incident/alerts dedupe/retry/no secrets/no provider | `threat-detection.test.ts` (4 tests); `phase25-35.test.ts` critical auto-containment, red alert subject/body redaction, duplicate enqueue suppressed, fake fetch success/failure, `providerConfigured: false` |
| Kill switch <5s, per-subsystem propagation, verification, escalation, preservation | `emergency-control.test.ts` (5 tests incl failure/SLA); `phase25-35.test.ts` kill switch via service, global control block, suspend/resume preserving files, quarantine/restore; `phase25-35.spec.ts` HTTP kill switch duration < 5s |
| Break-glass MFA + dual approval + expiry | `phase25-35.test.ts` break-glass test (`MFA_REQUIRED`, pending, blocked inspect, self-approve rejection, second admin approval, audit, expiry) |
| Prompt injection/exfil/source disclosure adversarial controls | `context-security.test.ts` (6 tests); `agent-runtime.test.ts` sanitizer refusal; web blocked exfil task |
| Hidden Studio routes return 403 | `features/studio/guard.ts` uses Next `forbidden()` with `experimental.authInterrupts`; every gated Studio page calls `assertStudioFeature`; nav hides links when feature denied |
| Admin routes audited + security permissions | `auditSecurity` writes audit + `admin_security_interventions`; assertions in break-glass and kill-switch tests |
| Safe adversarial fixtures documented | `tests/security/adversarial-fixtures.md`; `tests/e2e/workflows/phase25-35.md` |

## Blocked external legs (not claimed as live verified)

- Remote terminal runner execution (`AGENT_TERMINAL_RUNNER_URL/TOKEN`) — policy/redaction/fake-runtime verified; real container execution requires runner service.
- Remote preview browser stream (`PREVIEW_STREAM_PROVIDER_URL/TOKEN`) — ticket/input/viewport verified; real frames require provider service.
- External model provider (`AGENT_MODEL_PROVIDER_URL/TOKEN`) — local built-in planner verified; live remote model requires provider credentials.
- Email/webhook delivery (`SECURITY_ALERT_WEBHOOK_URL/TOKEN`) — outbox/retry/dedupe/fake-fetch verified; real email requires provider.
- Clerk production session revocation — local revocation + `pending`/`not_applicable` propagation tracked; live Clerk revocation requires production keys.
- Hosted Supabase migrations + pgTAP — static gates pass; hosted execution requires project credentials.

No test uses live malware, real credentials, live DDoS or destructive host commands.
