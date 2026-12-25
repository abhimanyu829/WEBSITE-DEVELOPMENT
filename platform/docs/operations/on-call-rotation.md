# On-call rotation

- **Primary on-call**: 1 week rotation (Mon 09:00 local handoff), **Secondary**: backup for SEV1 and escalations.
- **Paging**: production alerts route to the incident channel and primary on-call pager. Acknowledge within 5 minutes for SEV1, 15 minutes for SEV2, next business day for SEV3.
- **Handoff**: open incidents, ongoing degradations, recent deploys, DLQ size, webhook lag, sandbox active handles, model provider status.
- **Escalation**: primary → secondary → engineering lead → founder. Provider outages (Clerk/Supabase/Razorpay/Vercel/Fly/AI) follow `docs/runbooks/provider-outage.md`.
- **After hours**: SEV1 always; SEV2 if customer impact exceeds one workspace; SEV3 business hours.
