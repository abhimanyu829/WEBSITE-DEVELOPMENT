# Runbook: AI runtime security and kill switch

## Scope
Phases 25-35: AI agent runtime, agent terminal, isolated preview streaming,
session grants, changeset approvals, Security Operations Centre and emergency
intervention.

## Symptoms / triggers
- Red alert email (`CRITICAL SECURITY ALERT — AI DEVELOPMENT RUNTIME`) or
  `/admin/security` open incident.
- Auto-containment or policy denials on a live session.
- Suspicious terminal/network/agent activity or repeated denied operations.

## Immediate containment (target <= 5 seconds)
1. Open **Admin -> Security operations -> Live sessions** and select the
   affected session (or use `POST /api/admin/security/sessions/:id/terminate`
   with a recorded reason >= 4 chars).
2. Verify per-subsystem propagation: bff, agent runtime, terminal broker,
   workspace runtime, preview stream, MCP/connector grants, external identity.
   `external_identity` remains `pending` in production until Clerk confirmation;
   an incomplete result creates a critical incident and escalation verification.
3. For a whole workspace: **Global controls -> Disable AI agent execution /
   terminal / model provider / connector / MCP / egress / new editor sessions**
   (`POST /api/admin/security/global-controls`). For quarantine use
   **Isolate workspace**; data is preserved and restored only by explicit admin
   **Restore**.
4. For an account: **Suspend account** (reversible; terminates sessions,
   disables AI execution, preserves project assets and financial records).
   Resume requires a separate admin action with a reason.

## Investigation
- `/admin/security/incidents/:id`: triggering event, risk score, containment,
  alert delivery history and related revocations.
- `/admin/security/terminal` and execution detail: structured request, policy
  decision, redacted events (no live shell, no raw output).
- `/admin/security/revocations`: per-subsystem status, verification and SLA.
- `/admin/security/blocked-operations`, `agent-sessions`, `threat-detection`,
  `audit`.
- Raw source inspection is break-glass only: MFA verified, time-limited 15 min,
  justification >= 10 chars, dual approval for enterprise (`requestBreakGlass` +
  `approveBreakGlass` by a different admin), fully audited.

## Recovery
1. Identify root cause and fix policy/model/skill/connector config.
2. Re-enable global controls one at a time with a reason.
3. Restore workspace/account when cleared.
4. Verify `/api/cron/termination-verify` reports complete; check worker jobs
   `security-alerts`, `preview-cleanup`, `termination-verify`.

## Local/demo limitations
Without `AGENT_TERMINAL_RUNNER_URL/TOKEN`, terminal execution fails closed
(`TERMINAL_NOT_CONFIGURED`). Without `PREVIEW_STREAM_PROVIDER_URL/TOKEN`,
preview fails closed (`PREVIEW_NOT_CONFIGURED`). Without
`SECURITY_ALERT_WEBHOOK_URL/TOKEN`, alerts persist in the outbox and are not
emailed. In single-user demo mode, suspending the demo account blocks that
identity; a second admin account is required to resume in production.
