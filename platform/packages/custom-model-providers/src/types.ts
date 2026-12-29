export type CustomProviderType = "openai_compatible" | "anthropic_compatible" | "custom";
export type CustomProviderHealthStatus = "unknown" | "healthy" | "degraded" | "down";
export type CustomProviderUsageStatus = "success" | "error" | "timeout" | "rate_limited";

export interface CustomProviderConfig {
  id?: string;
  provider_key: string;
  display_name: string;
  provider_type: CustomProviderType;
  base_url: string;
  api_key_env_var?: string | null;
  /** Runtime-only decrypted API key (never persisted in plaintext or returned to clients). */
  api_key?: string | null;
  /** Runtime-only decrypted custom headers (never persisted in plaintext or returned to clients). */
  custom_headers?: Record<string, string> | null;
  encrypted_api_key?: string | null;
  api_key_last4?: string | null;
  encrypted_headers?: string | null;
  custom_headers_keys?: string[];
  model_metadata?: Record<string, { name?: string; reasoning?: boolean; image?: boolean }>;
  default_model_id?: string | null;
  models_available?: string[];
  capabilities?: Record<string, unknown>;
  is_enabled?: boolean;
  is_default_fallback?: boolean;
  health_status?: CustomProviderHealthStatus;
  last_health_check_at?: string | null;
  timeout_ms?: number;
  max_retries?: number;
  notes?: string | null;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface CustomProviderPlanPolicy {
  id?: string;
  provider_key: string;
  plan_key: string;
  is_allowed: boolean;
  max_requests_per_month?: number | null;
  max_tokens_per_request?: number | null;
  allowed_model_ids?: string[];
  created_at?: string;
  updated_at?: string;
}

export interface CustomProviderUsageStatusRow {
  id?: string | number;
  org_id: string;
  provider_key: string;
  model_id: string;
  request_id?: string | null;
  token_input?: number | null;
  token_output?: number | null;
  cost_estimate?: number | null;
  latency_ms?: number | null;
  status: CustomProviderUsageStatus;
  created_at?: string;
}

export interface CustomProviderHealthEventRow {
  id?: string | number;
  provider_key: string;
  event_type: "health_check" | "test_connection" | "model_list";
  success: boolean;
  latency_ms?: number | null;
  http_status?: number | null;
  error_code?: string | null;
  error_message?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
}

export interface CustomProviderAdminEventRow {
  id?: string | number;
  provider_key: string;
  action:
    | "created"
    | "updated"
    | "deleted"
    | "enabled"
    | "disabled"
    | "plan_policy_changed"
    | "test_connection_run"
    | "health_check_run";
  actor_user_id?: string | null;
  details?: Record<string, unknown> | null;
  created_at?: string;
}

export interface CustomProviderChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Native tool calling: id of the assistant tool_call this tool message answers. */
  tool_call_id?: string;
  /** Native tool calling: tool/function name for tool messages. */
  name?: string;
  /** Native tool calling: assistant message tool_calls echoed back to the provider. */
  tool_calls?: Array<{ id?: string; type?: "function"; function: { name: string; arguments: string } }>;
}

export interface CustomProviderToolDefinition {
  name: string;
  description: string;
  schema: unknown;
}

export interface CustomProviderChatInput {
  model: string;
  messages: CustomProviderChatMessage[];
  tools?: CustomProviderToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  stream?: boolean;
  /** Optional OpenAI-compatible response_format extension. */
  responseFormat?: { type: "json_object" | "text" };
}

export interface CustomProviderChatResult {
  content: string;
  toolCalls?: Array<{ name: string; arguments: unknown }>;
  tokenInput: number;
  tokenOutput: number;
  finishReason: string;
}

export interface CustomProviderTestResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
  errorCode?: string;
  httpStatus?: number;
}

export interface CustomProviderAdapter {
  providerKey: string;
  baseUrl: string;
  apiKeyEnvVar: string;
  testConnection(): Promise<CustomProviderTestResult>;
  listModels(): Promise<string[]>;
  chatCompletion(input: CustomProviderChatInput): Promise<CustomProviderChatResult>;
}

export interface ResolvedModelEndpoint {
  adapter: CustomProviderAdapter;
  providerKey: string;
  modelId: string;
  config: CustomProviderConfig;
  planPolicy: CustomProviderPlanPolicy;
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;
export type EnvLookup = (name: string) => string | undefined;

export interface CustomProviderRuntimeDeps {
  envLookup?: EnvLookup;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}
