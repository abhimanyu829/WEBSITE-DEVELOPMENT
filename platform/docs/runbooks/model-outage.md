# Runbook: AI model outage / quality regression

1. **Symptom**: `PROVIDER_ERROR`, latency spike, failed verification retries, or spike in "Not quite" feedback.
2. **Contain**: Admin → Models: disable affected model (calls then fail with `MODEL_DISABLED`; they never silently fall back). Enable/choose an alternative configured model in the Studio selector.
3. **Assess**: Admin → Analytics → model quality table (runs, failed runs, token cost, good/bad feedback). Generation runs record token/cost/error per run.
4. **Tune**: adjust `max_tokens_per_run`, `rate_limit_per_minute`, `allowed_plans`, `system_prompt`; use feedback comments to refine prompts or templates.
5. **Recover**: re-enable after provider status green and a smoke AI edit + build verification pass in staging.
