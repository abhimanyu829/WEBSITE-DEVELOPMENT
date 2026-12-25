# MCP server guide

`apps/mcp` is a standalone Node/TypeScript service using the MCP SDK with **Streamable HTTP** at `POST /mcp`. GET/DELETE return 405 (stateless, no server-initiated stream).

## Authentication
- **Workspace API keys** (`gl_mcp_…`): created in Dashboard → MCP, stored as SHA-256 hashes, revocable. Send `Authorization: Bearer gl_mcp_…`.
- **Clerk OAuth tokens**: obtained from Clerk's MCP server flow; verified with Clerk JWKS. The token `aud` must match `MCP_OAUTH_AUDIENCE` (defaults to `MCP_PUBLIC_URL`) and it must carry an organization (`org_id` or `o.id`). Wrong/missing audience → 401 re-authorize; missing org → 403.

## Tools
`getlayers_start` (call first), `list_templates`, `create_project_from_template`, `list_projects`, `get_project`, `read_file`, `apply_ai_edit`, `get_preview_url`, `deploy_project`, `list_deployments`, `get_usage`.

Mutating tools accept `idempotencyKey`. Preview URLs are signed for 15 minutes and bound to workspace + user. Every call checks `mcp_access`, feature flag `mcp`, per-workspace rate limits (120/min Pro, 300/min Full Stack via Upstash Redis) and writes `mcp_tool_audit` with redacted inputs.

## Client setup
Claude Desktop: `npx -y mcp-remote <MCP_PUBLIC_URL> --header "Authorization: Bearer <token>"`.
Cursor: `{ "mcpServers": { "getlayers": { "url": "<MCP_PUBLIC_URL>", "headers": { "Authorization": "Bearer <token>" } } } }`.

MCP never executes generated code; it calls the same internal services as the web editor.
