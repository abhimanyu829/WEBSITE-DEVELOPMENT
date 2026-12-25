# Status page operations

- Public URL: `/status` (in the marketing site group). It reads live checks from `checkHealth({ deep: true })` and components from `platform_status_components`.
- Default components: web, ai, sandbox, deployments, mcp. Component statuses: `operational`, `degraded`, `outage`, `maintenance`.
- Updating a component: update `platform_status_components` via Supabase SQL/service role (or extend the admin provider page) and note the reason; the page reflects changes on the next request (`force-dynamic`).
- During incidents, set affected components to `degraded`/`outage` before the first customer update; restore to `operational` only after `/health/ready` and key workflows are verified.
- The worker job `status-page-collector` is reserved for scheduled snapshot collection into `analytics_daily`; live status never depends on it.
