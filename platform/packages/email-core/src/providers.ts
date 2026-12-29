import { createHash, createHmac } from "node:crypto";
import { readEnv } from "@getlayers/shared/env";
import type { EmailProviderRow, ProviderSendInput, ProviderSendResult } from "./types";

function providerApiKey(provider: EmailProviderRow): string | undefined {
  if (provider.provider_key === "mock") return "mock";
  return readEnv(provider.api_key_env_var);
}

export function isProviderConfigured(provider: EmailProviderRow): boolean {
  if (provider.provider_key === "mock" || provider.provider_key.startsWith("mock_") || provider.metadata?.adapter === "mock") return true;
  if (provider.provider_key === "ses") {
    return Boolean(readEnv("AWS_SES_ACCESS_KEY_ID") && readEnv("AWS_SES_SECRET_ACCESS_KEY"));
  }
  if (provider.provider_key === "webhook") {
    const customUrl = typeof provider.metadata?.url === "string" ? provider.metadata.url : readEnv(`${provider.api_key_env_var}_URL`);
    return Boolean(customUrl && providerApiKey(provider));
  }
  return Boolean(providerApiKey(provider));
}

export function providerEnvStatus(provider: EmailProviderRow): { apiKeyConfigured: boolean; webhookSecretConfigured: boolean; missingEnvVars: string[]; webhookUrl: string | null } {
  const missingEnvVars: string[] = [];
  let apiKeyConfigured = true;
  if (provider.provider_key === "mock" || provider.provider_key.startsWith("mock_") || provider.metadata?.adapter === "mock") {
    apiKeyConfigured = true;
  } else if (provider.provider_key === "ses") {
    if (!readEnv("AWS_SES_ACCESS_KEY_ID")) missingEnvVars.push("AWS_SES_ACCESS_KEY_ID");
    if (!readEnv("AWS_SES_SECRET_ACCESS_KEY")) missingEnvVars.push("AWS_SES_SECRET_ACCESS_KEY");
    apiKeyConfigured = missingEnvVars.length === 0;
  } else {
    apiKeyConfigured = Boolean(readEnv(provider.api_key_env_var));
    if (!apiKeyConfigured) missingEnvVars.push(provider.api_key_env_var);
  }
  const webhookSecretConfigured = provider.webhook_secret_env_var ? Boolean(readEnv(provider.webhook_secret_env_var)) : false;
  return { apiKeyConfigured, webhookSecretConfigured, missingEnvVars, webhookUrl: provider.webhook_url ?? null };
}

function headersFor(provider: EmailProviderRow, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (provider.provider_key === "resend") headers.authorization = `Bearer ${readEnv("RESEND_API_KEY") ?? ""}`;
  if (provider.provider_key === "sendgrid") headers.authorization = `Bearer ${readEnv("SENDGRID_API_KEY") ?? ""}`;
  if (provider.provider_key === "postmark") headers["x-postmark-server-token"] = readEnv("POSTMARK_API_TOKEN") ?? "";
  return headers;
}

function classify(status: number): { retryable: boolean; permanent: boolean } {
  if (status >= 500 || status === 429 || status === 408) return { retryable: true, permanent: false };
  return { retryable: false, permanent: true };
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  return { status: response.status, body, headers: response.headers };
}

async function sendResend(input: ProviderSendInput): Promise<ProviderSendResult> {
  const { status, body } = await fetchJson(
    "https://api.resend.com/emails",
    {
      method: "POST",
      headers: headersFor(input.provider),
      body: JSON.stringify({
        from: `${input.fromName} <${input.fromEmail}>`,
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text,
        ...(input.replyTo ? { reply_to: input.replyTo } : {}),
        ...(input.headers && Object.keys(input.headers).length > 0 ? { headers: input.headers } : {}),
      }),
    },
    input.timeoutMs,
  );
  if (status >= 200 && status < 300) return { ok: true, providerMessageId: String(body.id ?? ""), statusCode: status };
  return { ok: false, statusCode: status, errorCode: errorCodeOf(body, `http_${status}`), ...classify(status) };
}

async function sendSendgrid(input: ProviderSendInput): Promise<ProviderSendResult> {
  const { status, body, headers } = await fetchJson(
    "https://api.sendgrid.com/v3/mail/send",
    {
      method: "POST",
      headers: headersFor(input.provider),
      body: JSON.stringify({
        personalizations: [{ to: input.to.map((email) => ({ email })), ...(input.headers && Object.keys(input.headers).length > 0 ? { headers: input.headers } : {}) }],
        from: { email: input.fromEmail, name: input.fromName },
        ...(input.replyTo ? { reply_to: { email: input.replyTo } } : {}),
        subject: input.subject,
        content: [
          { type: "text/plain", value: input.text },
          { type: "text/html", value: input.html },
        ],
      }),
    },
    input.timeoutMs,
  );
  if (status >= 200 && status < 300) return { ok: true, providerMessageId: headers.get("x-message-id") ?? `sg-${createHash("sha256").update(input.subject + input.to.join(",")).digest("hex").slice(0, 16)}`, statusCode: status };
  return { ok: false, statusCode: status, errorCode: errorCodeOf(body, `http_${status}`), ...classify(status) };
}

async function sendPostmark(input: ProviderSendInput): Promise<ProviderSendResult> {
  const { status, body } = await fetchJson(
    "https://api.postmarkapp.com/email",
    {
      method: "POST",
      headers: headersFor(input.provider, { accept: "application/json" }),
      body: JSON.stringify({
        From: `${input.fromName} <${input.fromEmail}>`,
        To: input.to.join(","),
        Subject: input.subject,
        HtmlBody: input.html,
        TextBody: input.text,
        ...(input.replyTo ? { ReplyTo: input.replyTo } : {}),
        ...(input.headers && Object.keys(input.headers).length > 0 ? { Headers: Object.entries(input.headers).map(([Name, Value]) => ({ Name, Value })) } : {}),
        MessageStream: "outbound",
      }),
    },
    input.timeoutMs,
  );
  if (status >= 200 && status < 300) return { ok: true, providerMessageId: String(body.MessageID ?? ""), statusCode: status };
  return { ok: false, statusCode: status, errorCode: errorCodeOf(body, `http_${status}`), ...classify(status) };
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}
function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}
function awsSigningKey(secret: string, date: string, region: string, service: string): Buffer {
  const kDate = hmac(`AWS4${secret}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

async function sendSes(input: ProviderSendInput): Promise<ProviderSendResult> {
  const region = readEnv("AWS_SES_REGION") ?? "ap-south-1";
  const accessKeyId = readEnv("AWS_SES_ACCESS_KEY_ID") ?? "";
  const secretAccessKey = readEnv("AWS_SES_SECRET_ACCESS_KEY") ?? "";
  const host = `email.${region}.amazonaws.com`;
  const endpoint = `https://${host}/v2/email/outbound-emails`;
  const body = JSON.stringify({
    FromEmailAddress: `${input.fromName} <${input.fromEmail}>`,
    Destination: { ToAddresses: input.to },
    ...(input.replyTo ? { ReplyToAddresses: [input.replyTo] } : {}),
    ...(input.headers && Object.keys(input.headers).length > 0 ? { EmailTags: Object.entries(input.headers).map(([Name, Value]) => ({ Name, Value })) } : {}),
    Content: {
      Simple: {
        Subject: { Data: input.subject, Charset: "UTF-8" },
        Body: { Html: { Data: input.html, Charset: "UTF-8" }, Text: { Data: input.text, Charset: "UTF-8" } },
      },
    },
  });
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const contentType = "application/json";
  const payloadHash = sha256Hex(body);
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "content-type;host;x-amz-date";
  const canonicalRequest = `POST\n/v2/email/outbound-emails\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${dateStamp}/${region}/ses/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256Hex(canonicalRequest)}`;
  const signature = hmac(awsSigningKey(secretAccessKey, dateStamp, region, "ses"), stringToSign).toString("hex");
  const { status, body: responseBody } = await fetchJson(
    endpoint,
    {
      method: "POST",
      headers: {
        "content-type": contentType,
        "x-amz-date": amzDate,
        authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
      body,
    },
    input.timeoutMs,
  );
  if (status >= 200 && status < 300) return { ok: true, providerMessageId: String(responseBody.MessageId ?? ""), statusCode: status };
  return { ok: false, statusCode: status, errorCode: errorCodeOf(responseBody, `http_${status}`), ...classify(status) };
}

async function sendMock(input: ProviderSendInput): Promise<ProviderSendResult> {
  const meta = input.provider.metadata ?? {};
  if (meta.mockFail === true || meta.mockFailStatus !== undefined) {
    const status = Number(meta.mockFailStatus ?? 503);
    return { ok: false, statusCode: status, errorCode: String(meta.mockErrorCode ?? "MOCK_PROVIDER_FAILURE"), ...classify(status) };
  }
  return { ok: true, providerMessageId: `mock-${createHash("sha256").update(`${input.subject}:${input.to.join(",")}:${Date.now()}`).digest("hex").slice(0, 20)}`, statusCode: 200 };
}

async function sendGenericWebhook(input: ProviderSendInput): Promise<ProviderSendResult> {
  const url = typeof input.provider.metadata?.url === "string" ? input.provider.metadata.url : readEnv(`${input.provider.api_key_env_var}_URL`);
  const token = providerApiKey(input.provider) ?? "";
  if (!url) return { ok: false, statusCode: 503, errorCode: "WEBHOOK_URL_MISSING", retryable: false, permanent: true };
  const { status, body } = await fetchJson(
    url,
    {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        from: { name: input.fromName, email: input.fromEmail },
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text,
        replyTo: input.replyTo ?? null,
        headers: input.headers ?? {},
      }),
    },
    input.timeoutMs,
  );
  if (status >= 200 && status < 300) return { ok: true, providerMessageId: String(body.id ?? body.messageId ?? ""), statusCode: status };
  return { ok: false, statusCode: status, errorCode: errorCodeOf(body, `http_${status}`), ...classify(status) };
}

function errorCodeOf(body: Record<string, unknown>, fallback: string): string {
  const candidate = body.code ?? body.name ?? body.message ?? body.error ?? fallback;
  return String(candidate).slice(0, 80);
}

export async function sendViaProvider(input: ProviderSendInput): Promise<ProviderSendResult> {
  try {
    if (input.provider.provider_key === "mock" || input.provider.provider_key.startsWith("mock_") || input.provider.metadata?.adapter === "mock") return await sendMock(input);
    if (input.provider.provider_key === "resend") return await sendResend(input);
    if (input.provider.provider_key === "sendgrid") return await sendSendgrid(input);
    if (input.provider.provider_key === "postmark") return await sendPostmark(input);
    if (input.provider.provider_key === "ses") return await sendSes(input);
    if (input.provider.provider_key === "webhook") return await sendGenericWebhook(input);
    return { ok: false, statusCode: 400, errorCode: "UNKNOWN_PROVIDER", retryable: false, permanent: true };
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    const timeout = name === "TimeoutError" || name === "AbortError" || /timeout/i.test(String(error));
    return { ok: false, errorCode: timeout ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK_ERROR", retryable: true, permanent: false };
  }
}

export async function checkProviderHealth(provider: EmailProviderRow): Promise<{ success: boolean; latencyMs: number; httpStatus: number | null; errorCode: string | null }> {
  const started = Date.now();
  if (!isProviderConfigured(provider)) {
    return { success: false, latencyMs: Date.now() - started, httpStatus: null, errorCode: "ENV_NOT_CONFIGURED" };
  }
  if (provider.provider_key === "mock" || provider.provider_key.startsWith("mock_") || provider.metadata?.adapter === "mock" || provider.provider_key === "webhook") {
    const failed = provider.metadata?.mockFail === true || provider.metadata?.mockFailStatus !== undefined;
    return { success: !failed, latencyMs: Date.now() - started, httpStatus: failed ? Number(provider.metadata?.mockFailStatus ?? 503) : 200, errorCode: failed ? "MOCK_PROVIDER_FAILURE" : null };
  }
  try {
    let url = "";
    const headers: Record<string, string> = {};
    if (provider.provider_key === "resend") {
      url = "https://api.resend.com/domains";
      headers.authorization = `Bearer ${readEnv("RESEND_API_KEY") ?? ""}`;
    } else if (provider.provider_key === "sendgrid") {
      url = "https://api.sendgrid.com/v3/scopes";
      headers.authorization = `Bearer ${readEnv("SENDGRID_API_KEY") ?? ""}`;
    } else if (provider.provider_key === "postmark") {
      url = "https://api.postmarkapp.com/server";
      headers["x-postmark-server-token"] = readEnv("POSTMARK_API_TOKEN") ?? "";
      headers.accept = "application/json";
    } else if (provider.provider_key === "ses") {
      url = `https://email.${readEnv("AWS_SES_REGION") ?? "ap-south-1"}.amazonaws.com/v2/email/account`;
      // SES health requires SigV4; absence of credentials is already handled above.
      headers["x-getlayers-health"] = "1";
    }
    const response = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(Math.min(provider.timeout_ms ?? 15000, 8000)) });
    return { success: response.ok, latencyMs: Date.now() - started, httpStatus: response.status, errorCode: response.ok ? null : `http_${response.status}` };
  } catch (error) {
    const timeout = /timeout|abort/i.test(error instanceof Error ? error.name + error.message : String(error));
    return { success: false, latencyMs: Date.now() - started, httpStatus: null, errorCode: timeout ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK_ERROR" };
  }
}
