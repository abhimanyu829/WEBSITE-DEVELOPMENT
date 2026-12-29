-- Correct the display label for the built-in deterministic Studio Local Engine.
-- Some deployments seeded provider='getlayers' model_id='studio-local-v1' with a
-- misleading cloud-model display name. This data-only migration is idempotent
-- and never changes model ids, providers, defaults or enablement.
update public.ai_model_configs
set display_name = 'Studio Local Engine',
    description = coalesce(nullif(trim(description), ''), 'Built-in deterministic UI editor. Works with no API key and never leaves this server.'),
    updated_at = now()
where provider = 'getlayers'
  and model_id = 'studio-local-v1'
  and display_name <> 'Studio Local Engine';
