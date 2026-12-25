import { limitsForPlan } from "@getlayers/shared";
import { monthWindow, nowIso } from "./base-store";
import { SEED_TEMPLATES, templateReadme } from "./seed-templates";
import type { AnyRow } from "./primitives";

export const DEMO_ORG_ID = "11111111-1111-4111-8111-111111111111";
export const DEMO_USER_ID = "22222222-2222-4222-8222-222222222222";
export const DEMO_ORG_SLUG = "abhibhideveloper-studio";
export const DEMO_PROJECT_ID = "55555555-5555-4555-8555-000000000001";
export const DEMO_CHAT_SESSION_ID = "66666666-6666-4666-8666-000000000001";

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function templateId(index: number): string {
  return `44444444-4444-4444-8444-${String(index + 1).padStart(12, "0")}`;
}

export function buildSeedData(): Record<string, AnyRow[]> {
  const now = nowIso();
  const window = monthWindow();

  const organizations: AnyRow[] = [
    {
      id: DEMO_ORG_ID,
      clerk_org_id: null,
      name: "Abhibhideveloper Studio",
      slug: DEMO_ORG_SLUG,
      plan: "pro",
      plan_status: "active",
      plan_source: "system",
      plan_current_period_end: window.end,
      suspended_at: null,
      created_at: daysAgo(42),
      updated_at: now,
    },
  ];

  const profiles: AnyRow[] = [
    {
      id: DEMO_USER_ID,
      clerk_user_id: null,
      email: "aarav@abhibhideveloper.tech",
      display_name: "Aarav Mehta",
      avatar_url: null,
      is_platform_admin: true,
      created_at: daysAgo(42),
      updated_at: now,
    },
  ];

  const organization_members: AnyRow[] = [
    { org_id: DEMO_ORG_ID, user_id: DEMO_USER_ID, role: "owner", created_at: daysAgo(42) },
  ];

  const entitlements: AnyRow[] = (Object.keys(limitsForPlan("pro")) as Array<keyof ReturnType<typeof limitsForPlan>>).map((feature) => ({
    org_id: DEMO_ORG_ID,
    feature,
    limit_value: limitsForPlan("pro")[feature],
    used_value: feature === "project_limit" ? 1 : 0,
    period_start: window.start,
    period_end: window.end,
    updated_at: now,
  }));

  const subscriptions: AnyRow[] = [
    {
      id: "77777777-7777-4777-8777-000000000001",
      org_id: DEMO_ORG_ID,
      razorpay_subscription_id: null,
      razorpay_order_id: null,
      razorpay_payment_id: null,
      plan: "pro",
      billing_cycle: "monthly",
      status: "active",
      current_period_start: window.start,
      current_period_end: window.end,
      created_at: daysAgo(30),
      updated_at: now,
    },
  ];

  const ai_model_configs: AnyRow[] = [
    {
      id: "33333333-3333-4333-8333-333333333301",
      provider: "getlayers",
      model_id: "studio-local-v1",
      display_name: "Studio Local Engine",
      description: "Built-in deterministic UI editor. Works with no API key and never leaves this server.",
      is_enabled: true,
      allowed_plans: ["free", "pro", "enterprise"],
      max_tokens_per_run: 8000,
      rate_limit_per_minute: 30,
      system_prompt: null,
      allowed_tools: ["create_file", "update_file", "delete_file", "replace_in_file"],
      input_price_per_mtok: 0,
      output_price_per_mtok: 0,
      is_default: true,
      created_by: DEMO_USER_ID,
      created_at: daysAgo(40),
      updated_at: now,
    },
    {
      id: "33333333-3333-4333-8333-333333333302",
      provider: "openai",
      model_id: "gpt-4.1",
      display_name: "GPT-4.1",
      description: "OpenAI flagship for precise, structured UI edits. Requires OPENAI_API_KEY.",
      is_enabled: false,
      allowed_plans: ["pro", "enterprise"],
      max_tokens_per_run: 12000,
      rate_limit_per_minute: 20,
      system_prompt: null,
      allowed_tools: ["create_file", "update_file", "delete_file", "replace_in_file"],
      input_price_per_mtok: 2,
      output_price_per_mtok: 8,
      is_default: false,
      created_by: DEMO_USER_ID,
      created_at: daysAgo(39),
      updated_at: now,
    },
    {
      id: "33333333-3333-4333-8333-333333333303",
      provider: "anthropic",
      model_id: "claude-sonnet-4-20250514",
      display_name: "Claude Sonnet 4",
      description: "Anthropic model with strong frontend design taste. Requires ANTHROPIC_API_KEY.",
      is_enabled: false,
      allowed_plans: ["pro", "enterprise"],
      max_tokens_per_run: 12000,
      rate_limit_per_minute: 20,
      system_prompt: null,
      allowed_tools: ["create_file", "update_file", "delete_file", "replace_in_file"],
      input_price_per_mtok: 3,
      output_price_per_mtok: 15,
      is_default: false,
      created_by: DEMO_USER_ID,
      created_at: daysAgo(38),
      updated_at: now,
    },
    {
      id: "33333333-3333-4333-8333-333333333304",
      provider: "google",
      model_id: "gemini-2.5-pro",
      display_name: "Gemini 2.5 Pro",
      description: "Google's long-context model for large page rewrites. Requires GOOGLE_AI_API_KEY.",
      is_enabled: false,
      allowed_plans: ["pro", "enterprise"],
      max_tokens_per_run: 12000,
      rate_limit_per_minute: 15,
      system_prompt: null,
      allowed_tools: ["create_file", "update_file", "delete_file", "replace_in_file"],
      input_price_per_mtok: 1.25,
      output_price_per_mtok: 10,
      is_default: false,
      created_by: DEMO_USER_ID,
      created_at: daysAgo(37),
      updated_at: now,
    },
    {
      id: "33333333-3333-4333-8333-333333333305",
      provider: "openrouter",
      model_id: "openai/gpt-4.1",
      display_name: "GPT-4.1 via OpenRouter",
      description: "Route through OpenRouter for fallback capacity. Requires OPENROUTER_API_KEY.",
      is_enabled: false,
      allowed_plans: ["pro", "enterprise"],
      max_tokens_per_run: 12000,
      rate_limit_per_minute: 20,
      system_prompt: null,
      allowed_tools: ["create_file", "update_file", "delete_file", "replace_in_file"],
      input_price_per_mtok: 2,
      output_price_per_mtok: 8,
      is_default: false,
      created_by: DEMO_USER_ID,
      created_at: daysAgo(36),
      updated_at: now,
    },
  ];

  const templates: AnyRow[] = [];
  const template_files: AnyRow[] = [];
  const projects: AnyRow[] = [];
  const project_files: AnyRow[] = [];
  const project_file_versions: AnyRow[] = [];
  const audit_logs: AnyRow[] = [
    {
      id: "88888888-8888-4888-8888-000000000001",
      org_id: DEMO_ORG_ID,
      actor_user_id: DEMO_USER_ID,
      action: "workspace.provisioned",
      resource_type: "organization",
      resource_id: DEMO_ORG_ID,
      metadata: { plan: "pro", mode: "seed" },
      ip: null,
      created_at: daysAgo(42),
    },
  ];

  SEED_TEMPLATES.forEach((tpl, index) => {
    const id = templateId(index);
    const created = daysAgo(30 - index);
    templates.push({
      id,
      org_id: null,
      slug: tpl.slug,
      title: tpl.title,
      description: tpl.description,
      category: tpl.category,
      framework: tpl.framework,
      tier: tpl.tier,
      thumbnail_url: tpl.thumbnail_url,
      source_bundle_key: null,
      prompt_text: tpl.prompt_text,
      tags: tpl.tags,
      build_status: "passed",
      build_log: `Build verified · entry index.html · self-contained HTML · 0 external scripts · ${(tpl.html.length / 1024).toFixed(1)} KB`,
      version: 1,
      is_published: true,
      is_featured: tpl.is_featured,
      created_by: DEMO_USER_ID,
      created_at: created,
      updated_at: created,
      published_at: created,
    });
    template_files.push({
      id: `44444444-4444-4444-9444-${String(index + 1).padStart(12, "0")}`,
      template_id: id,
      path: "index.html",
      content: tpl.html,
      created_at: created,
    });
    template_files.push({
      id: `44444444-4444-4444-a444-${String(index + 1).padStart(12, "0")}`,
      template_id: id,
      path: "README.md",
      content: templateReadme(tpl.title, tpl.slug),
      created_at: created,
    });
    audit_logs.push({
      id: `88888888-8888-4888-8888-${String(index + 10).padStart(12, "0")}`,
      org_id: null,
      actor_user_id: DEMO_USER_ID,
      action: "template.published",
      resource_type: "template",
      resource_id: id,
      metadata: { slug: tpl.slug, title: tpl.title },
      ip: null,
      created_at: created,
    });
  });

  // Seed one project so the Studio has an immediately explorable remix.
  const kova = SEED_TEMPLATES[0]!;
  const projectCreated = daysAgo(2);
  projects.push({
    id: DEMO_PROJECT_ID,
    org_id: DEMO_ORG_ID,
    template_id: templateId(0),
    name: "Kova — Spring Drop",
    slug: "kova-spring-drop",
    description: kova.description,
    status: "draft",
    preview_url: null,
    deployed_url: null,
    current_deployment_id: null,
    sandbox_id: null,
    created_by: DEMO_USER_ID,
    created_at: projectCreated,
    last_activity_at: projectCreated,
    updated_at: projectCreated,
    archived_at: null,
  });

  const seededFiles: { path: string; content: string }[] = [
    { path: "index.html", content: kova.html },
    { path: "README.md", content: templateReadme(kova.title, kova.slug) },
    { path: "site.json", content: JSON.stringify({ framework: kova.framework, template: kova.slug, version: 1 }, null, 2) },
  ];
  seededFiles.forEach((file, index) => {
    const fileId = `55555555-5555-4555-9555-${String(index + 1).padStart(12, "0")}`;
    project_files.push({
      id: fileId,
      project_id: DEMO_PROJECT_ID,
      path: file.path,
      content: file.content,
      binary_key: null,
      version: 1,
      updated_by: DEMO_USER_ID,
      created_at: projectCreated,
      updated_at: projectCreated,
    });
    project_file_versions.push({
      id: `55555555-5555-4555-a555-${String(index + 1).padStart(12, "0")}`,
      project_id: DEMO_PROJECT_ID,
      project_file_id: fileId,
      path: file.path,
      content: file.content,
      version: 1,
      created_by_ai: false,
      prompt_message_id: null,
      created_by: DEMO_USER_ID,
      created_at: projectCreated,
    });
  });

  const chat_sessions: AnyRow[] = [
    {
      id: DEMO_CHAT_SESSION_ID,
      project_id: DEMO_PROJECT_ID,
      org_id: DEMO_ORG_ID,
      user_id: DEMO_USER_ID,
      title: "Spring drop remix",
      created_at: projectCreated,
      updated_at: projectCreated,
    },
  ];
  const chat_messages: AnyRow[] = [
    {
      id: "66666666-6666-4666-9666-000000000001",
      session_id: DEMO_CHAT_SESSION_ID,
      project_id: DEMO_PROJECT_ID,
      role: "assistant",
      content:
        "This is your Kova remix. Tell me what to change in plain English — for example \"make the accent emerald green\", \"change the headline to Built for motion.\" or \"hide the story section\". Every edit is versioned and you can publish when it feels right.",
      model_config_id: "33333333-3333-4333-8333-333333333301",
      run_id: null,
      tool_calls: null,
      created_at: projectCreated,
    },
  ];

  const feature_flags: AnyRow[] = [
    { key: "deployments", enabled: true, description: "Allow users to publish projects to hosting.", updated_by: DEMO_USER_ID, updated_at: now },
    { key: "mcp", enabled: true, description: "Allow MCP server calls for entitled workspaces.", updated_by: DEMO_USER_ID, updated_at: now },
    { key: "premium_models", enabled: true, description: "Allow admin-enabled external AI models for Pro and above.", updated_by: DEMO_USER_ID, updated_at: now },
    { key: "maintenance_mode", enabled: false, description: "Pause project creation and AI runs for maintenance.", updated_by: DEMO_USER_ID, updated_at: now },
    { key: "self_serve_signup", enabled: true, description: "Allow new workspaces to self-provision on sign up.", updated_by: DEMO_USER_ID, updated_at: now },
  ];

  const usage_events: AnyRow[] = [
    {
      id: "99999999-9999-4999-8999-000000000001",
      org_id: DEMO_ORG_ID,
      user_id: DEMO_USER_ID,
      event_type: "project.created",
      metadata: { projectId: DEMO_PROJECT_ID, templateId: templateId(0) },
      created_at: projectCreated,
    },
  ];

  return {
    organizations,
    profiles,
    organization_members,
    entitlements,
    subscriptions,
    plan_overrides: [],
    ai_model_configs,
    templates,
    template_files,
    projects,
    project_files,
    project_file_versions,
    chat_sessions,
    chat_messages,
    generation_runs: [],
    deployments: [],
    custom_domains: [],
    mcp_connections: [],
    mcp_api_keys: [],
    mcp_tool_audit: [],
    usage_events,
    audit_logs,
    webhook_events: [],
    webhook_dlq: [],
    feature_flags,
    sandboxes: [],
    saved_looks: [],
    figma_frames: [],
  };
}
