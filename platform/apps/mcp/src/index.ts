import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { getLogger, initSentry, withRequestContext } from "@getlayers/observability";
import { env } from "./env";

const logger = getLogger("mcp");
initSentry({ dsn: env.sentryDsn, environment: env.sentryEnvironment, release: env.release, component: "mcp" });

const PORT = env.port;
const GETLAYERS_API_URL = env.apiUrl;
const INTERNAL_SECRET = env.internalSecret;

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const projectId = { type: "string", description: "Project id returned by create_project_from_template or list_projects." };
const idempotencyKey = { type: "string", description: "Optional unique key (8–120 chars) so a retried mutation is not applied twice.", minLength: 8, maxLength: 120 };

const TOOLS: ToolDefinition[] = [
  {
    name: "abhihideveloper_start",
    title: "Start ABHIBHIDEVELOPER session",
    description: "Call this first in every session. Returns the operating guide, vocabulary, workspace plan, entitlements, available admin-approved models, feature flags and connected Figma frames.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_templates",
    title: "List templates",
    description: "Search published, build-verified templates by keyword, category and limit. Returns ids, slugs, tiers, prompts and Studio URLs.",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", description: "Keyword matched against title, description, category and tags." },
        category: { type: "string", description: "Exact category, e.g. Portfolio, SaaS, E-commerce, Agency / Studio." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Maximum number of templates to return (default 30)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_project_from_template",
    title: "Create project from template",
    description: "Fork a published template into a new project owned by the authenticated workspace. Enforces the workspace plan tier and project limit.",
    inputSchema: {
      type: "object",
      properties: {
        templateId: { type: "string", description: "Template id from list_templates." },
        templateSlug: { type: "string", description: "Template slug (alternative to templateId), e.g. kova." },
        name: { type: "string", description: "Optional project name.", minLength: 2, maxLength: 80 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_projects",
    title: "List projects",
    description: "List active projects in the workspace with status, live URL, last activity and Studio URL.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_project",
    title: "Get project",
    description: "Get project metadata, a file tree summary (path, version, bytes) and the latest deployment.",
    inputSchema: { type: "object", properties: { projectId }, required: ["projectId"], additionalProperties: false },
  },
  {
    name: "read_file",
    title: "Read project file",
    description: "Read the full content of one project file. Use this before applying a precise edit or to inspect the current markup.",
    inputSchema: {
      type: "object",
      properties: { projectId, path: { type: "string", description: "Project-relative file path, e.g. index.html." } },
      required: ["projectId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "apply_ai_edit",
    title: "Apply AI edit",
    description: "Run the guarded AI editing pipeline with a plain-English prompt. Uses an admin-approved model allowed on the workspace plan, versions changed files, verifies the artifact and consumes one AI edit only when files change. Supports idempotencyKey.",
    inputSchema: {
      type: "object",
      properties: {
        projectId,
        prompt: { type: "string", description: "Plain-English description of the visual/content change.", minLength: 2, maxLength: 8000 },
        modelConfigId: { type: "string", description: "Optional admin model config id from abhihideveloper_start. Omit to use the default allowed model." },
        idempotencyKey,
      },
      required: ["projectId", "prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "get_preview_url",
    title: "Get signed preview URL",
    description: "Mint a short-lived (15 minute) signed URL rendering the project's current working files in an opaque CSP sandbox.",
    inputSchema: { type: "object", properties: { projectId }, required: ["projectId"], additionalProperties: false },
  },
  {
    name: "deploy_project",
    title: "Deploy project",
    description: "Verify, snapshot and publish the project. Returns a live URL. Supports provider local (ABHIBHIDEVELOPER Hosting, default) or vercel, and idempotencyKey.",
    inputSchema: {
      type: "object",
      properties: {
        projectId,
        provider: { type: "string", enum: ["local", "vercel"], description: "Hosting provider. Defaults to the server's configured provider." },
        idempotencyKey,
      },
      required: ["projectId"],
      additionalProperties: false,
    },
  },
  {
    name: "list_deployments",
    title: "List deployments",
    description: "List deployment history for one project or the whole workspace.",
    inputSchema: { type: "object", properties: { projectId: { type: "string", description: "Optional project id. Omit for all workspace deployments." } }, additionalProperties: false },
  },
  {
    name: "get_usage",
    title: "Get workspace usage",
    description: "Return plan, entitlement meters (used, limit, remaining), project count, deployment count and MCP call count for the authenticated workspace.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

function bearerToken(req: IncomingMessage): string {
  const header = String(req.headers.authorization || "");
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 2_000_000) throw new Error("Request body too large");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return undefined;
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : undefined;
}

async function callGateway(tool: string, args: unknown, rawKey: string): Promise<{ text: string; isError: boolean }> {
  const started = Date.now();
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${rawKey}`,
    };
    if (INTERNAL_SECRET) headers["x-internal-secret"] = INTERNAL_SECRET;
    const response = await fetch(`${GETLAYERS_API_URL}/api/internal/mcp/execute`, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify({ tool, args: args ?? {} }),
      signal: AbortSignal.timeout(120_000),
    });
    const json = (await response.json().catch(() => null)) as { data?: unknown; error?: unknown } | null;
    if (!response.ok) {
      logger.warn({ tool, status: response.status, durationMs: Date.now() - started }, "mcp gateway rejected tool call");
      return { text: JSON.stringify({ ok: false, error: json?.error ?? { code: "HTTP_" + response.status, message: "Gateway request failed" } }), isError: true };
    }
    logger.info({ tool, status: response.status, durationMs: Date.now() - started }, "mcp tool call completed");
    return { text: JSON.stringify({ ok: true, result: json?.data ?? {} }), isError: false };
  } catch (error) {
    logger.error({ tool, durationMs: Date.now() - started, err: error instanceof Error ? error.message : String(error) }, "mcp gateway unreachable");
    return {
      text: JSON.stringify({ ok: false, error: { code: "GATEWAY_UNREACHABLE", message: "Could not reach the ABHIBHIDEVELOPER API." } }),
      isError: true,
    };
  }
}

function buildMcpServer(rawKey: string): Server {
  const server = new Server({ name: "ABHIBHIDEVELOPER Studio", version: "1.0.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: { title: tool.title, readOnlyHint: ["abhihideveloper_start", "list_templates", "list_projects", "get_project", "read_file", "get_preview_url", "list_deployments", "get_usage"].includes(tool.name) },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    if (!TOOLS.some((tool) => tool.name === name)) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ ok: false, error: { code: "UNKNOWN_TOOL", message: `Unknown tool "${name}". Call tools/list to see available tools.` } }) }],
      };
    }
    const outcome = await callGateway(name, request.params.arguments, rawKey);
    return {
      isError: outcome.isError,
      content: [{ type: "text", text: outcome.text }],
    };
  });

  return server;
}

async function handleMcpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const origin = req.headers.origin;
  if (origin) {
    let allowed = false;
    try {
      const parsedOrigin = new URL(origin);
      const apiOrigin = new URL(GETLAYERS_API_URL).origin.toLowerCase();
      const isProd = env.nodeEnv === "production";
      const isLocalOrigin = !isProd && (parsedOrigin.hostname.toLowerCase() === "localhost" || parsedOrigin.hostname.toLowerCase() === "127.0.0.1");
      allowed = parsedOrigin.origin.toLowerCase() === apiOrigin || isLocalOrigin;
    } catch {
      allowed = false;
    }
    if (!allowed) {
      sendJson(res, 403, { error: "Origin not allowed." });
      return;
    }
  }
  const url = new URL(req.url || "/", "http://127.0.0.1");
  try {
    if (url.pathname === "/health" && req.method === "GET") {
      // Lightweight liveness only; never reflect upstream payload or trigger
      // expensive upstream probes from unauthenticated requests.
      sendJson(res, 200, { status: "ok", service: "getlayers-mcp" });
      return;
    }

    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: "Not found. The MCP endpoint is POST /mcp." });
      return;
    }

    // Stateless Streamable HTTP: one MCP server + transport per POST request.
    // GET/DELETE are not used because no server-initiated SSE stream or session is kept.
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST", "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. Use POST /mcp with Streamable HTTP." }, id: null }));
      return;
    }

    const rawKey = bearerToken(req);
    if (!rawKey) {
      res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "WWW-Authenticate": 'Bearer realm="abhihideveloper-mcp"' });
      res.end(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Send Authorization: Bearer gl_mcp_… in your MCP client headers." } }));
      return;
    }

    let body: unknown;
    try {
      body = await readBody(req);
    } catch (error) {
      sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: error instanceof Error ? error.message : "Invalid JSON body" }, id: null });
      return;
    }

    const server = buildMcpServer(rawKey);
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true, sessionIdGenerator: undefined } as unknown as ConstructorParameters<
      typeof StreamableHTTPServerTransport
    >[0]);
    res.on("close", () => {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "mcp request failed");
    sendJson(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal MCP server error" }, id: null });
  }
}

const httpServer = createServer((req, res) => {
  const requestIdHeader = req.headers["x-request-id"];
  const requestId = typeof requestIdHeader === "string" && requestIdHeader.length > 0 ? requestIdHeader : undefined;
  const route = (req.url || "/").split("?")[0] || "/";
  void withRequestContext(
    () =>
      handleMcpRequest(req, res).catch((error: unknown) => {
        logger.error({ err: error instanceof Error ? error.message : String(error) }, "mcp unhandled error");
        sendJson(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal MCP server error" }, id: null });
      }),
    { ...(requestId ? { requestId } : {}), route, task: "mcp-http" },
  );
});

function shutdown(signal: string): void {
  logger.info({ signal }, "mcp server shutting down");
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

httpServer.listen(PORT, () => {
  logger.info({ port: PORT, endpoint: `http://localhost:${PORT}/mcp`, apiUrl: GETLAYERS_API_URL }, "Streamable HTTP MCP server listening");
});
