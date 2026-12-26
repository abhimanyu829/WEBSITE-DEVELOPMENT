import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { AppError } from "@getlayers/shared";
import { env } from "@/lib/env";
import { ConnectorVault, type EncryptedCredential } from "@getlayers/connectors";

export interface McpToolCallResult {
  /** Raw MCP tool result; callers must route this through the tool gateway before using or displaying it. */
  result: unknown;
  latencyMs: number;
  toolName: string;
}

function resolveAccessToken(connection: Record<string, unknown>): string {
  const ref = connection.credential_ref;
  if (!ref || typeof ref !== "string") {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "MCP connection is not authorized. Complete the MCP authorization flow before using this server.", 503);
  }
  let record: EncryptedCredential;
  try {
    const parsed = JSON.parse(ref) as Partial<EncryptedCredential>;
    if (!parsed.ciphertext || !parsed.iv || !parsed.authTag || !parsed.keyId) throw new Error("incomplete credential record");
    record = { keyId: parsed.keyId, ciphertext: parsed.ciphertext, iv: parsed.iv, authTag: parsed.authTag, algorithm: "aes-256-gcm" };
  } catch {
    throw new AppError("CONNECTOR_AUTH_REQUIRED", "Stored MCP authorization could not be read. Re-authorize this server.", 401);
  }
  const vault = new ConnectorVault();
  const plaintext = vault.decrypt(record);
  let token = plaintext;
  try {
    const parsed = JSON.parse(plaintext) as Record<string, unknown>;
    if (parsed && typeof parsed.accessToken === "string" && parsed.accessToken) token = parsed.accessToken;
    else if (parsed && typeof parsed.token === "string" && parsed.token) token = parsed.token;
  } catch {
    // Plain token string stored in vault is valid.
  }
  if (!token.trim()) throw new AppError("CONNECTOR_AUTH_REQUIRED", "Stored MCP authorization is empty.", 401);
  return token;
}

/** Encrypt an MCP authorization token for storage in mcp_connections.credential_ref. Never returned to clients. */
export function encryptMcpCredential(token: string): string {
  if (!token || token.trim().length < 8) throw new AppError("VALIDATION_ERROR", "Enter a valid MCP access token.", 400);
  const vault = new ConnectorVault();
  return JSON.stringify(vault.encrypt(JSON.stringify({ accessToken: token.trim() })));
}

function parseRpcPayload(text: string, contentType: string): unknown {
  if (contentType.includes("text/event-stream")) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    for (const line of dataLines.reverse()) {
      try {
        return JSON.parse(line) as unknown;
      } catch {
        // Try the next event.
      }
    }
    throw new AppError("PROVIDER_ERROR", "MCP server returned an invalid event-stream response.", 502);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError("PROVIDER_ERROR", "MCP server returned a non-JSON response.", 502);
  }
}

/**
 * Minimal Streamable-HTTP MCP client. Real network execution against the user's authorized MCP
 * server happens only inside the gateway; missing authorization fails closed. Tokens are decrypted
 * server-side and never forwarded to the agent or browser.
 */
export async function callMcpTool(input: {
  connection: Record<string, unknown>;
  toolName: string;
  args: Record<string, unknown>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<McpToolCallResult> {
  const serverUrl = String(input.connection.server_url ?? "");
  if (!serverUrl) throw new AppError("VALIDATION_ERROR", "MCP connection has no server URL.", 400);
  if (input.connection.is_active === false) throw new AppError("CONFLICT", "MCP connection is not active.", 409);
  if (!/^[a-zA-Z0-9_.-]{1,120}$/.test(input.toolName)) throw new AppError("VALIDATION_ERROR", "Invalid MCP tool name.", 400);
  const token = resolveAccessToken(input.connection);
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const started = Date.now();
  let response: Response;
  try {
    const parsedUrl = new URL(serverUrl);
    const host = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const privateHost =
      parsedUrl.username || parsedUrl.password ||
      /^(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i.test(host) ||
      host === "::1" || (/^(fc|fd|fe80|ff)/i.test(host) && host.includes(":")) || /(^|\.)(internal|local|localhost)$/i.test(host);
    if (env.isStrictProduction && (parsedUrl.protocol !== "https:" || privateHost)) {
      throw new AppError("VALIDATION_ERROR", "MCP server URL must be https and cannot target private or loopback addresses.", 400);
    }
    if (!env.isStrictProduction && parsedUrl.protocol !== "https:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(parsedUrl.hostname)) {
      throw new AppError("VALIDATION_ERROR", "MCP server URL must use https.", 400);
    }
    if (privateHost && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(parsedUrl.hostname)) {
      throw new AppError("VALIDATION_ERROR", "MCP server URL cannot target private or metadata addresses.", 400);
    }
    if (privateHost && env.isStrictProduction) {
      throw new AppError("VALIDATION_ERROR", "MCP server URL cannot target loopback or private addresses in production.", 400);
    }
    if (!privateHost) {
      try {
        const answers = await lookup(host, { all: true, verbatim: true });
        const blockedAddress = (address: string) =>
          /^(0\.|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i.test(address) ||
          address === "::1" ||
          address === "::" ||
          (address.includes(":") && (/^(fc|fd|fe[89ab]|ff|::ffff:|::\d|::[0-9a-f]{1,4}:|64:ff9b|2001:db8|2001:0?:|2001:10|2001:2|2002:|100::)/i.test(address) || !/^[23][0-9a-f]{3}:/i.test(address)));
        if (answers.some((answer) => blockedAddress(answer.address.toLowerCase().replace(/^\[|\]$/g, "")))) {
          throw new AppError("VALIDATION_ERROR", "MCP server hostname resolves to a private or metadata address.", 400);
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError("VALIDATION_ERROR", "MCP server hostname could not be resolved safely.", 400);
      }
    }
    response = await fetchImpl(serverUrl, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: `gl_${randomUUID()}`,
        method: "tools/call",
        params: { name: input.toolName, arguments: input.args ?? {} },
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 20_000),
    });
  } catch (error) {
    throw new AppError("PROVIDER_ERROR", `MCP server could not be reached: ${error instanceof Error ? error.message : "network error"}`, 502);
  }
  const text = await response.text();
  if (!response.ok) throw new AppError("PROVIDER_ERROR", `MCP server returned HTTP ${response.status}.`, 502);
  const payload = parseRpcPayload(text, response.headers.get("content-type") ?? "") as { result?: unknown; error?: { code?: number; message?: string } };
  if (payload && typeof payload === "object" && payload.error) {
    throw new AppError("PROVIDER_ERROR", `MCP tool call failed: ${String(payload.error.message ?? "server error").slice(0, 240)}`, 502);
  }
  return { result: payload && typeof payload === "object" ? payload.result ?? null : null, latencyMs: Date.now() - started, toolName: input.toolName };
}
