import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, KeyRound, ShieldCheck, Terminal, Workflow } from "lucide-react";
import { CopyButton } from "@/components/CopyButton";
import { env } from "@/lib/env";

export const metadata: Metadata = {
  title: "MCP server",
  description: "Connect Claude Desktop, Cursor, Codex or any MCP client to ABHIBHIDEVELOPER Studio. List templates, create projects, apply AI edits, get signed previews and deploy — all audited and entitlement-checked.",
};

function resolvePublicMcpUrl(): string {
  return env.mcpPublicUrl;
}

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

const tools = [
  ["abhihideveloper_start", "Call first in every session. Returns the operating guide, vocabulary, plan, entitlements, available models, feature flags and connected Figma frames."],
  ["list_templates", "Search published templates by keyword, category and limit. Returns ids, slugs, tiers, prompts and Studio URLs."],
  ["create_project_from_template", "Fork a template into a new project in the authenticated workspace. Enforces plan tier and project limits."],
  ["list_projects", "List active projects in the workspace with status, live URL and last activity."],
  ["get_project", "Read project metadata, file tree summary (path, version, byte size) and the latest deployment."],
  ["read_file", "Read one project file by path. Path traversal and hidden files are rejected."],
  ["apply_ai_edit", "Run the guarded AI edit pipeline with a plain-English prompt. Supports modelConfigId and idempotencyKey; returns changed files and token usage."],
  ["get_preview_url", "Mint a 15-minute signed preview URL rendering the current working files in an opaque CSP sandbox."],
  ["deploy_project", "Verify, snapshot and publish the project. Supports provider (local | vercel) and idempotencyKey."],
  ["list_deployments", "Deployment history for one project or the whole workspace."],
  ["get_usage", "Plan, entitlement meters, project count, deployment count and MCP call count."],
];

export default function McpPage() {
  const mcpUrl = resolvePublicMcpUrl();
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">
            <Workflow size={14} /> Agent-native delivery channel
          </span>
          <h1>The library, inside your AI agent.</h1>
          <p>ABHIBHIDEVELOPER ships a standalone MCP server with Streamable HTTP. Connect Claude Desktop, Cursor, Codex or a custom agent, then search templates, fork projects, prompt-edit them, preview and publish — without leaving the agent.</p>
          <div className="chip-row" style={{ marginTop: 22 }}>
            <Link href="/dashboard/mcp" className="btn btn-primary">
              <KeyRound size={16} /> Create an MCP key
            </Link>
            <Link href="/docs#mcp" className="btn btn-ghost">
              Read protocol notes <ArrowUpRight size={15} />
            </Link>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 30 }}>
        <div className="shell">
          <div className="three-col">
            <div className="glass-card">
              <div className="card-icon">
                <Terminal size={18} />
              </div>
              <h3>1 · Production endpoint</h3>
              <p>Connect directly to the hosted Streamable HTTP MCP server at <code>/mcp</code> — or run it locally for development.</p>
              <Code title="endpoint">{`# Production
${mcpUrl}

# Local development
cd platform && pnpm --dir apps/mcp dev
# → http://localhost:3001/mcp`}</Code>
            </div>
            <div className="glass-card">
              <div className="card-icon">
                <KeyRound size={18} />
              </div>
              <h3>2 · Create a workspace key</h3>
              <p>Keys start with <code>gl_mcp_</code>, are shown once, and are stored only as a SHA-256 hash. Revoke any key instantly from the dashboard.</p>
              <div className="alert info">The key is bound to your workspace and plan. Every MCP action is scoped to it and written to the audit log.</div>
            </div>
            <div className="glass-card">
              <div className="card-icon">
                <ShieldCheck size={18} />
              </div>
              <h3>3 · Connect your agent</h3>
              <p>Use the config below for Claude Desktop or Cursor. The first call should always be <code>abhihideveloper_start</code>.</p>
              <div className="chip-row">
                <span className="chip">120 calls/min Pro</span>
                <span className="chip">300 calls/min Full Stack</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section style={{ paddingBottom: 50 }}>
        <div className="shell">
          <div className="two-col">
            <div className="glass-card">
              <h3>Claude Desktop</h3>
              <p style={{ marginBottom: 14 }}>Add this to <code>claude_desktop_config.json</code>, then restart Claude Desktop.</p>
              <Code title="claude_desktop_config.json">{`{
  "mcpServers": {
    "abhibhideveloper": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "${mcpUrl}",
        "--header",
        "Authorization: Bearer gl_mcp_YOUR_KEY"
      ]
    }
  }
}`}</Code>
            </div>
            <div className="glass-card">
              <h3>Cursor</h3>
              <p style={{ marginBottom: 14 }}>Create <code>.cursor/mcp.json</code> in your project or add it globally in Cursor settings.</p>
              <Code title=".cursor/mcp.json">{`{
  "mcpServers": {
    "abhibhideveloper": {
      "url": "${mcpUrl}",
      "headers": {
        "Authorization": "Bearer gl_mcp_YOUR_KEY"
      }
    }
  }
}`}</Code>
              <h3 style={{ marginTop: 22 }}>Generic HTTP client</h3>
              <Code title="JSON-RPC over Streamable HTTP">{`curl -N ${mcpUrl} \\
  -H "Authorization: Bearer gl_mcp_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`}</Code>
            </div>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="section-head">
            <div style={{ display: "grid", gap: 12 }}>
              <span className="eyebrow-pill">Tool registry · 11 tools</span>
              <h2>What your agent can do.</h2>
            </div>
            <p>Every tool validates its arguments with Zod, returns structured errors, and enforces the same entitlement gates as the web Studio.</p>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 250 }}>Tool</th>
                  <th>What it does</th>
                </tr>
              </thead>
              <tbody>
                {tools.map(([name, description]) => (
                  <tr key={name}>
                    <td>
                      <span className="mono" style={{ color: "#dfe6ff", fontSize: 12.5 }}>{name}</span>
                    </td>
                    <td style={{ color: "#bcbcbc", lineHeight: 1.55 }}>{description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 10 }}>
        <div className="shell">
          <div className="bento-grid">
            <div className="glass-card">
              <h3>Example agent session</h3>
              <p style={{ marginBottom: 14 }}>A typical end-to-end flow from an empty conversation to a live URL.</p>
              <Code title="agent → abhihideveloper">{`abhihideveloper_start {}
→ { plan: "pro", modes: ["search_pick", "extend", …], availableModels: [...] }

list_templates { search: "portfolio" }
→ { templates: [{ slug: "juno-arce", tier: "free", … }] }

create_project_from_template { templateSlug: "juno-arce", name: "Juno — 2026" }
→ { project: { id: "…", status: "draft" } }

apply_ai_edit {
  projectId: "…",
  prompt: "Make the accent emerald green and change the headline to Design with intent.",
  idempotencyKey: "edit-2026-01"
}
→ { changedFiles: [{ path: "index.html", op: "update_file" }], tokens: {…} }

get_preview_url { projectId: "…" }
→ { previewUrl: "…/preview/…?exp=…&token=…", expiresAt: "…" }

deploy_project { projectId: "…", idempotencyKey: "deploy-2026-01" }
→ { url: "…/sites/…", status: "ready", provider: "local" }`}</Code>
            </div>
            <div style={{ display: "grid", gap: 18, alignContent: "start" }}>
              <div className="glass-card">
                <h3>Security &amp; audit</h3>
                <ul className="prose" style={{ paddingLeft: 18, margin: "12px 0 0", fontSize: 13.5 }}>
                  <li>Keys are hashed with SHA-256; revocation takes effect on the next call.</li>
                  <li><code>mcp_access</code> entitlement and the global <code>mcp</code> feature flag are checked before dispatch.</li>
                  <li>Per-workspace rate limit via Upstash Redis (in-process fallback locally).</li>
                  <li>Inputs/outputs are redacted and truncated in <code>mcp_tool_audit</code>; denied calls are recorded too.</li>
                  <li>MCP can never execute generated code in the control plane; previews and deploys use CSP-sandboxed artifacts.</li>
                </ul>
              </div>
              <div className="glass-card">
                <h3>Connect Figma + MCP</h3>
                <p>The planned Figma relay stores frame lineage in <code>figma_frames</code> and returns connected files from <code>abhihideveloper_start</code>. See the <Link href="/figma" style={{ textDecoration: "underline" }}>Figma page</Link> for the design-partner program.</p>
                <Link href="/dashboard/mcp" className="btn btn-primary btn-sm" style={{ marginTop: 16 }}>
                  Manage keys & clients <ArrowUpRight size={14} />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
