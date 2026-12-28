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

-- Ciphertext columns must never be readable through the authenticated Data API,
-- even by platform admins. Server-side code accesses the vault via service_role.
revoke select (encrypted_api_key, encrypted_headers) on public.custom_model_providers from anon, authenticated;
revoke all on public.custom_model_providers from anon;
revoke all on public.custom_model_providers from authenticated;
grant select (
  id, provider_key, display_name, provider_type, base_url, api_key_env_var,
  default_model_id, models_available, capabilities, is_enabled,
  is_default_fallback, health_status, last_health_check_at, timeout_ms,
  max_retries, notes, created_by, created_at, updated_at, api_key_last4,
  custom_headers_keys, model_metadata
) on public.custom_model_providers to authenticated;
grant select, insert, update, delete on public.custom_model_providers to service_role;

-- Keep existing RLS admin-only policy explicit.
alter table public.custom_model_providers enable row level security;
alter table public.custom_model_providers force row level security;

