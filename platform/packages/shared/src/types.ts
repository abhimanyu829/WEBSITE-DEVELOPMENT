import type { FeatureKey, PlanId } from "./plans";

export type PlanStatus = "active" | "trialing" | "past_due" | "canceled" | "paused";
export type TemplateTier = "free" | "pro" | "enterprise";
export type TemplateBuildStatus = "pending" | "passed" | "failed";
export type ProjectStatus = "draft" | "building" | "preview_ready" | "deployed" | "failed" | "archived";
export type ModelProvider = "getlayers" | "openai" | "anthropic" | "google" | "openrouter";
export type DeploymentStatus = "queued" | "building" | "ready" | "failed" | "deleted";
export type McpAuditStatus = "ok" | "error" | "denied";

export type JsonObject = Record<string, unknown>;

export interface BaseRow {
  id: string;
  created_at: string;
}

export interface OrganizationRow extends BaseRow {
  clerk_org_id: string | null;
  name: string;
  slug: string;
  plan: PlanId;
  plan_status: PlanStatus;
  plan_source: "system" | "razorpay" | "manual";
  plan_current_period_end: string | null;
  suspended_at: string | null;
  updated_at: string;
}

export interface ProfileRow extends BaseRow {
  clerk_user_id: string | null;
  email: string;
  display_name: string | null;
  avatar_url: string | null;
  is_platform_admin: boolean;
  updated_at: string;
}

export interface OrganizationMemberRow {
  org_id: string;
  user_id: string;
  role: "owner" | "admin" | "member";
  created_at: string;
}

export interface SubscriptionRow extends BaseRow {
  org_id: string;
  razorpay_subscription_id: string | null;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  plan: PlanId;
  billing_cycle: string;
  status: string;
  current_period_start: string | null;
  current_period_end: string | null;
  updated_at: string;
}

export interface EntitlementRow {
  org_id: string;
  feature: FeatureKey;
  limit_value: number;
  used_value: number;
  period_start: string;
  period_end: string;
  updated_at: string;
}

export interface PlanOverrideRow extends BaseRow {
  org_id: string;
  plan: PlanId | null;
  feature: FeatureKey | null;
  limit_value: number | null;
  expires_at: string | null;
  reason: string;
  created_by: string | null;
}

export interface TemplateRow extends BaseRow {
  org_id: string | null;
  slug: string;
  title: string;
  description: string;
  category: string;
  framework: string;
  tier: TemplateTier;
  thumbnail_url: string | null;
  source_bundle_key: string | null;
  prompt_text: string;
  tags: string[];
  build_status: TemplateBuildStatus;
  build_log: string | null;
  version: number;
  is_published: boolean;
  is_featured: boolean;
  created_by: string | null;
  updated_at: string;
  published_at: string | null;
}

export interface TemplateFileRow extends BaseRow {
  template_id: string;
  path: string;
  content: string;
}

export interface TemplateVersionRow extends BaseRow {
  template_id: string;
  version: number;
  snapshot: JsonObject;
  build_status: TemplateBuildStatus;
  created_by: string | null;
}

export interface ProjectRow extends BaseRow {
  org_id: string;
  template_id: string | null;
  name: string;
  slug: string;
  description: string;
  status: ProjectStatus;
  preview_url: string | null;
  deployed_url: string | null;
  current_deployment_id: string | null;
  sandbox_id: string | null;
  created_by: string | null;
  source_template_version?: number | null;
  source_template_hash?: string | null;
  last_activity_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface ProjectFileRow extends BaseRow {
  project_id: string;
  path: string;
  content: string;
  binary_key: string | null;
  version: number;
  updated_by: string | null;
  updated_at: string;
}

export interface ProjectFileVersionRow extends BaseRow {
  project_id: string;
  project_file_id: string;
  path: string;
  content: string;
  version: number;
  created_by_ai: boolean;
  prompt_message_id: string | null;
  created_by: string | null;
}

export interface ChatSessionRow extends BaseRow {
  project_id: string;
  org_id: string;
  user_id: string | null;
  title: string;
  updated_at: string;
}

export interface ChatMessageRow extends BaseRow {
  session_id: string;
  project_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  model_config_id: string | null;
  run_id: string | null;
  tool_calls: JsonObject[] | null;
}

export interface GenerationRunRow extends BaseRow {
  project_id: string;
  session_id: string;
  org_id: string;
  user_id: string | null;
  model_config_id: string | null;
  prompt_message_id: string | null;
  idempotency_key: string | null;
  status: "running" | "succeeded" | "failed";
  token_input: number;
  token_output: number;
  cost_estimate: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface AiModelConfigRow extends BaseRow {
  provider: ModelProvider;
  model_id: string;
  display_name: string;
  description: string;
  is_enabled: boolean;
  allowed_plans: PlanId[];
  max_tokens_per_run: number;
  rate_limit_per_minute: number;
  system_prompt: string | null;
  allowed_tools: string[];
  input_price_per_mtok: number;
  output_price_per_mtok: number;
  is_default: boolean;
  created_by: string | null;
  updated_at: string;
}

export interface DeploymentRow extends BaseRow {
  project_id: string;
  org_id: string;
  status: DeploymentStatus;
  provider: string;
  provider_deployment_id: string | null;
  url: string | null;
  logs: string | null;
  snapshot: { path: string; content: string }[] | null;
  idempotency_key: string | null;
  created_by: string | null;
  finished_at: string | null;
}

export interface CustomDomainRow extends BaseRow {
  org_id: string;
  project_id: string;
  domain: string;
  verification_status: "pending" | "verified" | "failed";
  cname_target: string;
  verified_at: string | null;
  ssl_status: "pending" | "active" | "failed";
}

export interface McpConnectionRow extends BaseRow {
  org_id: string;
  user_id: string | null;
  server_url: string;
  server_label: string;
  auth_type: string;
  credential_ref: string | null;
  is_active: boolean;
}

export interface McpApiKeyRow extends BaseRow {
  org_id: string;
  user_id: string | null;
  label: string;
  key_prefix: string;
  key_hash: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface McpToolAuditRow extends BaseRow {
  org_id: string;
  user_id: string | null;
  tool_name: string;
  input_summary: string;
  output_summary: string;
  latency_ms: number;
  status: McpAuditStatus;
}

export interface UsageEventRow {
  id: string;
  org_id: string;
  user_id: string | null;
  event_type: string;
  metadata: JsonObject | null;
  created_at: string;
}

export interface AuditLogRow extends BaseRow {
  org_id: string | null;
  actor_user_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  metadata: JsonObject | null;
  ip: string | null;
}

export interface WebhookEventRow {
  event_id: string;
  provider: string;
  event_type: string;
  status: "received" | "processed" | "failed" | "duplicate";
  error: string | null;
  created_at: string;
  processed_at: string | null;
}

export interface WebhookDlqRow extends BaseRow {
  provider: string;
  event_id: string;
  payload: JsonObject;
  error: string;
  attempts: number;
  last_attempt_at: string | null;
  resolved_at: string | null;
}

export interface FeatureFlagRow {
  key: string;
  enabled: boolean;
  description: string;
  updated_by: string | null;
  updated_at: string;
}

export interface SandboxRow extends BaseRow {
  org_id: string;
  project_id: string;
  provider: string;
  provider_sandbox_id: string;
  status: "provisioning" | "ready" | "in_use" | "idle" | "failed" | "destroyed";
  preview_token_hash: string | null;
  last_used_at: string;
  expires_at: string;
}

export interface SavedLookRow extends BaseRow {
  org_id: string;
  user_id: string | null;
  tool_slug: string;
  params: JsonObject;
  prompt_text: string | null;
}

export interface FigmaFrameRow extends BaseRow {
  org_id: string;
  user_id: string | null;
  project_id: string | null;
  template_id: string | null;
  figma_file_key: string;
  figma_node_id: string;
  last_synced_at: string | null;
}

export interface AuthContext {
  userId: string;
  orgId: string;
  role: "owner" | "admin" | "member";
  plan: PlanId;
  email: string;
  displayName: string;
  isPlatformAdmin: boolean;
  isElevatedAdmin?: boolean;
  /** Phase 25-35 privileged admin permissions (least privilege). Elevated/demo admins receive all. */
  securityPermissions?: string[];
  isDemo: boolean;
}

export interface TemplateWithFiles extends TemplateRow {
  files?: TemplateFileRow[];
}

export interface ProjectWithFiles extends ProjectRow {
  files?: ProjectFileRow[];
}

export interface ProjectActivityLogRow extends BaseRow {
  project_id: string;
  org_id: string;
  user_id: string | null;
  action: string;
  metadata: JsonObject | null;
}

export interface SupportTicketRow extends BaseRow {
  org_id: string;
  created_by: string | null;
  subject: string;
  body: string;
  status: "open" | "in_progress" | "resolved" | "closed";
  priority: "low" | "normal" | "high" | "urgent";
  updated_at: string;
}

export interface GenerationFeedbackRow extends BaseRow {
  org_id: string;
  user_id: string | null;
  project_id: string;
  run_id: string;
  model_config_id: string | null;
  rating: "good" | "bad";
  comment: string | null;
}

export interface PlatformStatusComponentRow {
  key: string;
  name: string;
  status: "operational" | "degraded" | "outage" | "maintenance";
  description: string;
  updated_at: string;
}

export interface PlanSnapshot {
  org: OrganizationRow;
  entitlements: EntitlementRow[];
}

export interface PublicTemplate {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: string;
  framework: string;
  tier: "free" | "pro" | "enterprise";
  thumbnail_url: string | null;
  prompt_text: string;
  tags: string[];
  version: number;
  is_featured: boolean;
  published_at: string | null;
}

export interface ChangedFileLike {
  path: string;
  before: string | null;
  after: string | null;
  op: string;
  summary: string;
}
