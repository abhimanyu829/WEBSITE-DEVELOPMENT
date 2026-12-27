-- Additive migration: encrypted per-provider API key, custom headers, and model metadata
-- for custom model providers configured directly in the Admin UI (no hardcoded .env needed).
-- Ciphertexts use AES-256-GCM with AAD binding via CONNECTOR_VAULT_KEY; raw values are never returned.

alter table public.custom_model_providers
  add column if not exists encrypted_api_key text,
  add column if not exists api_key_last4 text,
  add column if not exists encrypted_headers text,
  add column if not exists custom_headers_keys text[] not null default '{}',
  add column if not exists model_metadata jsonb not null default '{}'::jsonb;

alter table public.custom_model_providers
  alter column api_key_env_var drop not null; -- safe-migration: allow-destructive (relax NOT NULL for vault-backed providers; backward compatible)

-- Keep existing RLS admin-only policy explicit.
alter table public.custom_model_providers enable row level security;
alter table public.custom_model_providers force row level security;

