import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, BookOpen, Terminal } from "lucide-react";
import { CopyButton } from "@/components/CopyButton";

export const metadata: Metadata = {
  title: "Documentation",
  description: "ABHIBHIDEVELOPER Studio documentation: quickstart, architecture, data model, Clerk auth, Razorpay billing, template uploads, AI pipeline, sandbox security, deployment, MCP and API reference.",
};

function Code({ title, children }: { title: string; children: string }) {
  return (
    <div className="code-block">
      <div className="code-block-head">
        <span>{title}</span>
        <CopyButton text={children} />
      </div>
      <pre>{children}</pre>
    </div>
  );
}

const nav = [
  ["quickstart", "Quickstart"],
  ["architecture", "Architecture"],
  ["data-model", "Data model"],
  ["auth", "Auth & tenancy"],
  ["billing", "Billing"],
  ["templates", "Templates"],
  ["studio", "AI Studio"],
  ["pipeline", "AI pipeline"],
  ["sandbox", "Sandbox & security"],
  ["deploy", "Hosting"],
  ["mcp", "MCP server"],
  ["api", "API reference"],
  ["operate", "Operations & phases"],
];

export default function DocsPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">
            <BookOpen size={14} /> Documentation centre
          </span>
          <h1>Everything you need to run the platform.</h1>
          <p>From local demo mode to a production deployment with Clerk, Supabase, Razorpay and a remote sandbox pool — this is the working handbook for ABHIBHIDEVELOPER Studio.</p>
        </div>
      </section>

      <section style={{ paddingBottom: 60 }}>
        <div className="shell docs-layout">
          <aside className="docs-nav" aria-label="Docs sections">
            {nav.map(([id, label]) => (
              <a key={id} href={`#${id}`}>
                {label}
              </a>
            ))}
          </aside>

          <div className="prose">
            <h2 id="quickstart">Quickstart</h2>
            <p>
              The monorepo lives in <code>platform/</code>. The existing static export at the repository root (<code>index.html</code> and <code>assets/</code>) is never modified — the new platform is a separate Next.js application that reuses its visual language and extends it with the Studio, dashboard and admin panel.
            </p>
            <Code title="terminal">{`cd platform
pnpm install
pnpm dev:web        # http://localhost:3000
pnpm dev:mcp        # http://localhost:3001/mcp (second terminal)`}</Code>
            <p>
              With no environment variables, the web app starts in <strong>local demo mode</strong>: a seeded workspace, a JSON-backed store, the built-in Studio Local Engine and demo plan activation. This is blocked from production by setting <code>ALLOW_DEMO_MODE=false</code>.
            </p>
            <div className="alert info">
              <Terminal size={16} style={{ flex: "0 0 auto", marginTop: 2 }} />
              <span>
                Demo mode signs every request into the seeded workspace as its owner and platform admin so you can evaluate all surfaces. Never enable it on a public production deployment. See <a href="#auth" style={{ textDecoration: "underline" }}>Auth &amp; tenancy</a>.
              </span>
            </div>

            <h2 id="architecture">Architecture</h2>
            <p>
              The platform separates a <strong>control plane</strong> (Next.js web + BFF, MCP adapter, model gateway, billing, admin) from a <strong>data plane</strong> (sandboxes, previews, deployed sites). Untrusted generated HTML is never executed in the control plane.
            </p>
            <Code title="repository layout">{`platform/
├── apps/
│   ├── web/        Next.js 16 App Router · BFF · Studio · admin · dashboard
│   ├── mcp/        Standalone MCP server (Streamable HTTP)
│   └── worker/     Reconciliation / cron worker
├── packages/
│   ├── db/         Domain store · local JSON + Supabase Postgres adapters
│   ├── ai/         Model gateway · prompts · built-in local engine
│   ├── sandbox/    SandboxProvider interface · local + remote adapters
│   ├── deploy/     DeploymentProvider · local hosting + Vercel adapter
│   ├── shared/     Zod schemas · types · plans · path policy · errors · env reader
│   ├── ui/         Design tokens · helpers
│   ├── observability/ pino logger · AsyncLocalStorage request context · redact · Sentry
│   └── config/     Shared strict TS preset · env parser · ESLint/Prettier presets
└── packages/db/supabase/migrations/  Full Postgres schema, RLS, storage policies`}</Code>
            <p>
              In production, deploy <code>apps/web</code> to Vercel (or any Node host), <code>apps/mcp</code> to a long-running container or Fly.io/Railway, the worker on a 5-minute cron, Postgres on Supabase (or Neon via its Postgres connection), and object storage on Supabase Storage or S3/R2 for binary assets.
            </p>

            <h2 id="data-model">Data model</h2>
            <p>
              The full schema is checked in at <code>platform/packages/db/supabase/migrations/0001_init.sql</code> (mirrored at <code>platform/supabase/migrations/</code>). Every tenant-scoped table carries <code>org_id</code>, has RLS enabled, and is filtered explicitly by the server-side store. Key entities:
            </p>
            <ul>
              <li><strong>organizations, profiles, organization_members</strong> — mirrors Clerk organisations and users.</li>
              <li><strong>subscriptions, entitlements, plan_overrides</strong> — billing records, materialised plan limits and audited manual overrides.</li>
              <li><strong>templates, template_files</strong> — admin-uploaded, build-verified starter sites with version numbers.</li>
              <li><strong>projects, project_files, project_file_versions</strong> — forkable workspaces with immutable per-file snapshots.</li>
              <li><strong>chat_sessions, chat_messages, generation_runs</strong> — conversation history, token counts, cost estimates and idempotency keys.</li>
              <li><strong>ai_model_configs</strong> — the admin-controlled model registry: enablement, allowed plans, budgets, rate limits and system prompts.</li>
              <li><strong>deployments, custom_domains</strong> — immutable HTML snapshots, provider records and DNS verification state.</li>
              <li><strong>mcp_api_keys, mcp_connections, mcp_tool_audit</strong> — hashed credentials, client registry and per-call audit records.</li>
              <li><strong>webhook_events, webhook_dlq, audit_logs, usage_events, feature_flags</strong> — billing idempotency, replay queue, audit trail and runtime switches.</li>
            </ul>
            <Code title="entitlement gates (plans.ts)">{`free        project_limit 2    ai_edits 20     deployments 1    mcp_access 0  premium_models 0  custom_domains 0
pro         project_limit 20   ai_edits 1000   deployments 20   mcp_access 1  premium_models 1  custom_domains 3
enterprise  project_limit 200  ai_edits 10000  deployments 200  mcp_access 1  premium_models 1  custom_domains 50`}</Code>

            <h2 id="auth">Auth &amp; tenancy</h2>
            <p>
              Authentication uses <strong>Clerk</strong>. Clerk Organizations are the tenant boundary; when a user signs in, <code>getAuthContext()</code> resolves the active organisation to an internal workspace UUID, upserts the profile and membership, and returns <code>{`{ userId, orgId, role, plan, email, displayName, isPlatformAdmin, isDemo }`}</code>. Every route handler and service receives that context.
            </p>
            <ul>
              <li>Platform admin access is granted only by <code>profiles.is_platform_admin</code>, a Clerk metadata claim, or an email in <code>PLATFORM_ADMIN_EMAILS</code>. An ordinary organisation admin is not a platform admin.</li>
              <li>In Supabase, RLS policies compare <code>org_id</code> to the internal workspace looked up from the Clerk JWT <code>org_id</code>. The web server uses the service role and always scopes queries by <code>auth.orgId</code>.</li>
              <li>Never expose the service-role key or Clerk secret key to the browser.</li>
            </ul>
            <Code title=".env.local (production shape)">{`NEXT_PUBLIC_APP_URL=https://studio.example.com
ALLOW_DEMO_MODE=false

# Clerk
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_live_...
CLERK_SECRET_KEY=sk_live_...
PLATFORM_ADMIN_EMAILS=founder@example.com

# Supabase (becomes the primary store automatically when set)
SUPABASE_URL=https://YOUR-PROJECT.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...

# Razorpay
RAZORPAY_KEY_ID=rzp_live_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
RAZORPAY_PLAN_PRO_MONTHLY=plan_...
RAZORPAY_PLAN_PRO_YEARLY=plan_...

# AI providers (only enable models whose keys exist)
OPENAI_API_KEY=...
ANTHROPIC_API_KEY=...
GOOGLE_AI_API_KEY=...
OPENROUTER_API_KEY=...

# MCP + tokens
MCP_INTERNAL_SECRET=...
MCP_PUBLIC_URL=https://mcp.example.com/mcp
PREVIEW_TOKEN_SECRET=...
CRON_SECRET=...
UPSTASH_REDIS_REST_URL=...
UPSTASH_REDIS_REST_TOKEN=...

# Optional deployment + sandbox
DEFAULT_DEPLOY_PROVIDER=local
VERCEL_TOKEN=...
SANDBOX_SERVICE_URL=...
SANDBOX_SERVICE_TOKEN=...`}</Code>

            <h2 id="billing">Billing with Razorpay</h2>
            <p>
              Checkout starts at <code>POST /api/billing/checkout</code>. Pro uses Razorpay Subscriptions when <code>RAZORPAY_PLAN_PRO_MONTHLY</code> / <code>YEARLY</code> are configured, and falls back to a one-time order otherwise. Full Stack is always a one-time lifetime order. The browser opens Razorpay Checkout; the handler posts the payment ids and signature to <code>POST /api/billing/verify</code>, which verifies the HMAC-SHA256 signature before activating entitlements.
            </p>
            <ul>
              <li><strong>Webhook:</strong> <code>POST /api/billing/razorpay/webhook</code> captures the raw body, verifies <code>x-razorpay-signature</code>, deduplicates by event id in <code>webhook_events</code>, then applies subscription or order events.</li>
              <li><strong>Order paid / payment captured:</strong> maps <code>notes.orgId</code> and <code>notes.plan</code> back to the workspace and re-materialises entitlements idempotently.</li>
              <li><strong>Failures:</strong> thrown processing errors are stored in <code>webhook_dlq</code> and returned as HTTP 500 so Razorpay retries. Admins can replay from the Billing page.</li>
              <li><strong>Reconciliation:</strong> <code>POST /api/admin/billing/reconcile</code> or the worker calls Razorpay to repair drift from missed webhooks.</li>
            </ul>
            <Code title="entitlement consumption">{`POST /api/projects/[id]/chat   → check entitlement: ai_edits (only consumed on a successful changing edit)
POST /api/projects            → check entitlement: project_limit (active projects count)
POST /api/projects/[id]/deploy → check entitlement: deployments (consumed when provider is ready)
POST /api/mcp/keys             → check entitlement: mcp_access (boolean)
POST /api/domains              → check entitlement: custom_domains
external model provider        → check entitlement: premium_models`}</Code>

            <h2 id="templates">Templates &amp; admin upload</h2>
            <p>
              Admins upload a self-contained HTML file from <Link href="/admin/templates">/admin/templates</Link> (or POST to <code>/api/templates</code>). Uploads are validated before they enter the catalog: complete HTML document, <code>&lt;title&gt;</code>, responsive viewport meta, no external scripts or stylesheets, no <code>javascript:</code> URLs, and a 1.5 MB ceiling. Only templates with <code>build_status = passed</code> can be published.
            </p>
            <ul>
              <li>Template files are stored in <code>template_files</code>. Forking copies them into <code>project_files</code> and writes initial <code>project_file_versions</code>.</li>
              <li>Tier gating: Free workspaces can remix Free templates; Pro adds Pro templates; Full Stack adds Enterprise templates.</li>
              <li>Templates that have been used by any project cannot be deleted — unpublish them instead. Every publish, unpublish, re-verify and delete writes an audit log.</li>
            </ul>
            <Code title="self-contained template hooks the AI engine understands">{`<style>
  :root { --bg: ...; --ink: ...; --accent: ...; --accent-2: ...; --radius: 22px; --font-display: 'Onest', sans-serif; }
</style>
<h1 data-edit="headline">…</h1>        <!-- headline, subheadline, cta-label, section-title, footer-note -->
<p data-edit="subheadline">…</p>
<section data-section="pricing">…</section>  <!-- hide/show sections by name -->`}</Code>

            <h2 id="studio">The Lovable-style AI Studio</h2>
            <p>
              <code>/studio/[projectId]</code> is a three-pane workspace: chat on the left, live sandboxed preview in the centre, and files + version history on the right. The preview is rendered with <code>srcDoc</code> inside an iframe with <code>sandbox="allow-scripts allow-forms allow-popups"</code> — no <code>allow-same-origin</code>, so generated scripts run in an opaque origin and cannot touch platform cookies, storage or APIs.
            </p>
            <ul>
              <li><strong>Chat:</strong> plain-English prompts, model selector restricted to admin-approved models on your plan, suggestion chips, <kbd>Ctrl/⌘ + Enter</kbd> to send, inline error recovery and per-edit changed-file chips.</li>
              <li><strong>Preview:</strong> desktop / tablet / mobile widths, refresh, and “open signed preview” which mints a 15-minute URL you can share with a teammate or agent.</li>
              <li><strong>Code pane:</strong> read-only file viewer with changed markers and per-file version history. Restoring a version writes a new snapshot; nothing is ever lost.</li>
              <li><strong>Publish:</strong> one click validates, snapshots, deploys and returns a live URL. Deployments are listed in the top bar; any ready deployment can be promoted again to roll back.</li>
            </ul>

            <h2 id="pipeline">AI model gateway &amp; generation pipeline</h2>
            <p>
              One prompt runs through a deterministic, observable pipeline — not an open-ended agent:
            </p>
            <ol>
              <li>Resolve the requested model; reject if missing, disabled, not allowed on your plan, or missing its provider API key.</li>
              <li>Enforce provider eligibility (<code>premium_models</code>), per-model per-minute rate limit and the <code>ai_edits</code> entitlement. If an idempotency key matches an earlier run, return that result without re-applying or re-charging.</li>
              <li>Estimate context tokens against the model&apos;s <code>max_tokens_per_run</code>; reject with a clear message when over budget.</li>
              <li>Call the selected adapter: built-in deterministic engine, OpenAI, Anthropic, Google or OpenRouter. The model returns strict JSON <code>{`{ message, operations[] }`}</code> validated by Zod.</li>
              <li>Validate every path and operation, apply all operations, write immutable file versions, and verify the artifact through the sandbox provider. On verification failure the model gets the issues and may repair — at most two retries.</li>
              <li>Record token usage, cost estimate, assistant message, usage event and audit log; consume one AI edit only when files actually changed.</li>
            </ol>
            <p>
              The built-in <strong>Studio Local Engine</strong> is deterministic and free: it edits CSS variables (background, accent, secondary accent, text, radius, display font), <code>data-edit</code> copy hooks, section visibility and dark/light themes. It is ideal for demos and tests; external providers can be enabled by an admin once their API key is set.
            </p>

            <h2 id="sandbox">Sandbox &amp; security model</h2>
            <ul>
              <li><strong>Static artifact verification:</strong> every preview, AI edit and deployment passes through <code>validateStaticArtifact</code> — file-count, size, complete document, title, viewport, no external scripts/styles, no <code>javascript:</code> URLs.</li>
              <li><strong>Opaque-origin previews and hosting:</strong> preview and published responses carry a strict CSP <code>sandbox</code> header, <code>connect-src &apos;none&apos;</code>, <code>base-uri &apos;none&apos;</code> and <code>form-action &apos;none&apos;</code>. Generated JS cannot call authenticated platform APIs.</li>
              <li><strong>Path policy:</strong> <code>validateProjectPath</code> rejects absolute paths, drive letters, <code>..</code>, hidden segments, control characters, reserved Windows names, symlink-style escapes and over-long paths on every write.</li>
              <li><strong>Remote sandbox adapter:</strong> set <code>SANDBOX_SERVICE_URL</code> and <code>SANDBOX_SERVICE_TOKEN</code> to route create/sync/build/preview/destroy through an E2B, Daytona, Modal or self-hosted Kubernetes + gVisor pool. That service must enforce non-root, read-only rootfs, default-deny egress (including <code>169.254.169.254</code>), no service-account token, CPU/memory/PID limits and TTL cleanup.</li>
              <li><strong>Production hosting origin:</strong> serve published sites from a separate domain (for example <code>*.sites.example.com</code>) in addition to the CSP sandbox. Local hosting already isolates generated code, but a separate origin is stronger cookie isolation.</li>
              <li><strong>Rate limiting:</strong> in-process fallback for local development; Upstash Redis when <code>UPSTASH_REDIS_REST_URL/TOKEN</code> are configured, used for AI model calls and MCP per-workspace limits.</li>
            </ul>

            <h2 id="deploy">Deployment &amp; hosting</h2>
            <p>
              Publishing calls <code>POST /api/projects/[id]/deploy</code>. The project snapshot is verified, an immutable <code>deployments</code> row is created, and the selected <code>DeploymentProvider</code> runs:
            </p>
            <ul>
              <li><strong>local</strong> (default) — serves the snapshot at <code>/sites/[projectId]</code> with CSP sandbox headers. Every past deployment stays available at <code>/sites/[projectId]?d=[deploymentId]</code>; promoting a historical one is instant rollback.</li>
              <li><strong>vercel</strong> — inline-files static deploy via <code>VERCEL_TOKEN</code>; the returned URL is stored on the deployment.</li>
            </ul>
            <p>
              Custom domains live at <Link href="/dashboard/domains">/dashboard/domains</Link>. Adding one consumes the <code>custom_domains</code> entitlement and returns the CNAME target (<code>CUSTOM_DOMAIN_CNAME_TARGET</code>). Verification resolves the CNAME with DNS and only verifies on a match. Connect the verified hostname at your hosting provider or edge router.
            </p>

            <h2 id="mcp">MCP server</h2>
            <p>
              <code>apps/mcp</code> is a standalone Streamable HTTP MCP server. It does not hold business logic: every tool call is forwarded to <code>POST /api/internal/mcp/execute</code> with the caller&apos;s <code>gl_mcp_…</code> API key. The web BFF hashes the key, resolves the workspace and runs the same services and entitlement gates as the browser.
            </p>
            <Code title="tools exposed by apps/mcp">{`abhihideveloper_start               structured guide, vocabulary, plan, entitlements, models, flags
list_templates                search published templates
create_project_from_template  fork a template into a workspace project
list_projects                 list active projects
get_project                   metadata, file tree summary, latest deployment
read_file                     read a project file
apply_ai_edit                 run the guarded AI editing pipeline
get_preview_url               mint a 15-minute signed preview URL
deploy_project                verify, snapshot and publish
list_deployments              deployment history (project or workspace)
get_usage                     entitlements, usage and limits`}</Code>
            <p>
              API keys are shown once and stored as SHA-256 hashes. Every call is rate-limited per workspace (120/min Pro, 300/min Enterprise), checked against <code>mcp_access</code>, and written to <code>mcp_tool_audit</code> with redacted inputs, latency and status. See the <Link href="/mcp">MCP setup page</Link> for client configs.
            </p>

            <h2 id="api">API reference</h2>
            <Code title="public + workspace routes">{`GET    /api/health
GET    /api/me
GET    /api/templates?search=&category=
POST   /api/templates                       (platform admin)
PATCH  /api/templates/:id                   (platform admin)
POST   /api/templates/:id/publish           (platform admin)
POST   /api/templates/:id/reverify          (platform admin)
DELETE /api/templates/:id                   (platform admin)

GET    /api/projects
POST   /api/projects                        { templateId, name? }
GET    /api/projects/:id                    project + files + messages + models + deployments
PATCH  /api/projects/:id                    { name?, description?, status?: "archived" }
DELETE /api/projects/:id                    archive project
POST   /api/projects/:id/chat               { prompt, modelConfigId?, idempotencyKey? }
POST   /api/projects/:id/deploy             { provider?: "local"|"vercel", idempotencyKey? }
POST   /api/projects/:id/rollback           { deploymentId }
GET    /api/projects/:id/files/restore?path= file versions
POST   /api/projects/:id/files/restore      { versionId }
POST   /api/projects/:id/preview-url        signed preview (15 min)

GET    /sites/:projectId[?d=:deploymentId]  hosted site (CSP sandbox)
GET    /preview/:projectId?exp=&token=      signed preview (CSP sandbox)

POST   /api/billing/checkout                { plan: "pro"|"enterprise", billingOption }
POST   /api/billing/verify                  Razorpay signature verification
POST   /api/billing/demo-activate           demo mode only
POST   /api/billing/razorpay/webhook        raw-body HMAC verified webhook

GET/POST /api/mcp/keys                      list / create MCP API key
DELETE /api/mcp/keys/:id                    revoke key
GET/POST /api/mcp/connections               list / register MCP client URL
DELETE /api/mcp/connections/:id
GET/POST /api/domains                       list / add custom domain
POST   /api/domains/:id                     verify CNAME
DELETE /api/domains/:id
POST   /api/internal/mcp/execute            MCP tool gateway

POST   /api/admin/models                    create model config
PATCH  /api/admin/models/:id                update model config
DELETE /api/admin/models/:id                delete or disable
POST   /api/admin/orgs/:id/plan             manual plan override (audited)
POST   /api/admin/orgs/:id/suspend          suspend / unsuspend
PUT    /api/admin/flags/:key                toggle feature flag
POST   /api/admin/billing/reconcile         reconcile Razorpay subscriptions
POST   /api/admin/dlq/:id/replay            replay failed webhook
GET/POST /api/cron/reconcile                worker reconciliation (CRON_SECRET)`}</Code>
            <p>
              All JSON responses are wrapped as <code>{`{ data }`}</code> on success and <code>{`{ error: { code, message, details? } }`}</code> on failure. Error codes include <code>UNAUTHENTICATED</code>, <code>FORBIDDEN</code>, <code>VALIDATION_ERROR</code>, <code>ENTITLEMENT_REQUIRED</code>, <code>MODEL_DISABLED</code>, <code>MODEL_NOT_AVAILABLE</code>, <code>PROVIDER_NOT_CONFIGURED</code>, <code>RATE_LIMITED</code>, <code>BUILD_FAILED</code>, <code>INVALID_SIGNATURE</code> and <code>INTERNAL_ERROR</code>.
            </p>

            <h2 id="operate">Operations &amp; 12-phase delivery</h2>
            <p>
              The build follows the 12-phase plan: (1) monorepo, config and CI baseline → (2) Clerk auth, tenancy, Postgres and RLS → (3) Razorpay billing and entitlements → (4) admin template upload and verification → (5) project forking, file tree and versioning → (6) admin-controlled AI gateway and pipeline → (7) sandbox validation, preview proxy and security → (8) Lovable-style Studio → (9) deployment, rollback and custom domains → (10) MCP server and audit → (11) complete admin and user surfaces → (12) hardening, observability and launch.
            </p>
            <div className="two-col" style={{ marginTop: 16 }}>
              <div className="glass-card">
                <h3>Monitoring checklist</h3>
                <p>Watch webhook failures and DLQ growth, AI provider error rate and latency, build failure rate, entitlement denials, MCP rate-limit hits, and deployment success. Structured JSON logs carry <code>requestId</code>, <code>orgId</code>, <code>userId</code> and <code>projectId</code>.</p>
              </div>
              <div className="glass-card">
                <h3>Launch checklist</h3>
                <p>Set <code>ALLOW_DEMO_MODE=false</code>, rotate all secrets, configure Clerk production keys + webhook, run the Supabase migration, verify RLS with a cross-tenant test, add Razorpay webhook URL and secrets, set <code>CRON_SECRET</code>, configure Upstash, and test one real payment and one deploy.</p>
              </div>
            </div>
            <div style={{ marginTop: 24, display: "flex", gap: 10, flexWrap: "wrap" }}>
              <Link href="/mcp" className="btn btn-primary">
                MCP setup guide <ArrowUpRight size={15} />
              </Link>
              <Link href="/admin" className="btn btn-ghost">
                Open admin panel <ArrowUpRight size={15} />
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
