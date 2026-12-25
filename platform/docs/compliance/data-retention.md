# Data retention policy

- **Workspace content** (projects, files, versions, chats, generations, deployments, domains, templates): retained until the workspace is deleted or archived policy purges it; user-initiated deletion removes workspace rows immediately and is logged in the platform audit entry.
- **Audit logs**: retained 24 months on a rolling basis (legal/security). **Usage events**: 12 months.
- **Webhook events & DLQ**: 90 days for processed entries; unresolved DLQ retained until resolved.
- **Backups / PITR**: 7–30 days depending on Supabase plan; deleted data ages out with backup rotation.
- **Support tickets**: retained 24 months after closure.
- **Logs**: structured application logs retained 30 days (longer in the log platform if configured); request bodies are not logged; sensitive fields are redacted by `packages/observability/src/redact.ts`.
- **Sub-processor data**: Clerk, Supabase, Razorpay and Sentry follow their own retention settings; configure retention windows in those consoles before launch.
