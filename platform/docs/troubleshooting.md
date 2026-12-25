# Troubleshooting

| Symptom | Check |
|---|---|
| `PROVIDER_NOT_CONFIGURED` / model rejects | Admin → Models shows whether the provider key is present; enable only configured models. |
| `ENTITLEMENT_REQUIRED` | Plan limit reached: AI edits, deployments, project limit, MCP access, premium models or custom domains. |
| `RATE_LIMITED` | Per-model/min limit (web) or MCP 120/300 per min; Upstash Redis shared limiter is used when configured. |
| `MODEL_DISABLED` | Admin disabled the model. Select another model; silent fallback never happens. |
| Preview/Deploy `BUILD_FAILED` | Template/site must be a complete HTML document with title, viewport meta, no external scripts/styles or `javascript:` URLs. |
| Clerk webhook failing | Verify `CLERK_WEBHOOK_SIGNING_SECRET`, endpoint `/api/webhooks/clerk`, and Svix headers. Failures land in DLQ; worker retries. |
| Razorpay webhook failing | Verify raw-body `RAZORPAY_WEBHOOK_SECRET`. Replay from Admin → Billing → DLQ or trigger reconciliation. |
| MCP OAuth 401 audience mismatch | Register the MCP server in Clerk with the exact full URL used in `MCP_OAUTH_AUDIENCE` and re-authorize with that resource. |
| Storage signed URL denied | Object path must be `orgs/{org_id}/...` and the client must be created with the user-scoped Clerk/Supabase JWT, never service role. |
| Production build fails env validation | `ALLOW_DEMO_MODE=false` requires all keys in `.env.example`; for local demo build set `ALLOW_DEMO_MODE=true`. |
