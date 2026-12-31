import { readEnv } from "@getlayers/shared/env";
import type { BillingPhoneVerificationDelivery } from "@getlayers/billing-gate";

const VOBIZ_API_BASE = "https://api.vobiz.ai/api/v1";
const VOBIZ_REQUEST_TIMEOUT_MS = 12_000;

export type VobizOtpChannel = "whatsapp" | "sms";

export interface VobizWhatsAppConfig {
  mode: "whatsapp";
  authId: string;
  authToken: string;
  channelId?: string;
  wabaId?: string;
  templateName: string;
  templateLang: string;
}

export interface VobizSmsConfig {
  mode: "sms";
  authId: string;
  authToken: string;
  fromNumber: string;
  dltEntityId?: string;
  dltHeaderId?: string;
  dltTemplateId?: string;
  smsTemplate: string;
}

export type VobizConfig = VobizWhatsAppConfig | VobizSmsConfig;

export function readVobizConfig(): VobizConfig | null {
  const authId = (readEnv("VOBIZ_AUTH_ID") ?? "").trim();
  const authToken = (readEnv("VOBIZ_AUTH_TOKEN") ?? "").trim();
  if (!authId || !authToken) return null;

  const explicitChannel = (readEnv("VOBIZ_CHANNEL") ?? "").trim().toLowerCase();
  const channelId = (readEnv("VOBIZ_WHATSAPP_CHANNEL_ID") ?? "").trim();
  const wabaId = (readEnv("VOBIZ_WHATSAPP_WABA_ID") ?? "").trim();
  const templateName = (readEnv("VOBIZ_WHATSAPP_TEMPLATE_NAME") ?? "").trim();
  const templateLang = (readEnv("VOBIZ_WHATSAPP_TEMPLATE_LANG") ?? "").trim() || "en_US";

  // Prefer WhatsApp OTP when explicitly selected or configured (no India DLT required).
  if ((explicitChannel === "whatsapp" || (!explicitChannel && (channelId || wabaId))) && (channelId || wabaId) && templateName) {
    return {
      mode: "whatsapp",
      authId,
      authToken,
      ...(channelId ? { channelId } : {}),
      ...(wabaId ? { wabaId } : {}),
      templateName,
      templateLang,
    };
  }

  const fromNumber = (readEnv("VOBIZ_FROM_NUMBER") ?? "").trim();
  if (!fromNumber) return null;
  const dltEntityId = (readEnv("VOBIZ_DLT_ENTITY_ID") ?? "").trim();
  const dltHeaderId = (readEnv("VOBIZ_DLT_HEADER_ID") ?? "").trim();
  const dltTemplateId = (readEnv("VOBIZ_DLT_TEMPLATE_ID") ?? "").trim();
  const smsTemplate = (readEnv("VOBIZ_SMS_TEMPLATE") ?? "").trim() || "Your AbhibhiDeveloper verification code is {code}. Valid for 10 minutes.";
  return {
    mode: "sms",
    authId,
    authToken,
    fromNumber,
    ...(dltEntityId ? { dltEntityId } : {}),
    ...(dltHeaderId ? { dltHeaderId } : {}),
    ...(dltTemplateId ? { dltTemplateId } : {}),
    smsTemplate,
  };
}

/**
 * Sends a 6-digit OTP via Vobiz REST API (WhatsApp Authentication template OR SMS).
 * Fails closed when credentials/channel/template are missing so no unverified bypass occurs.
 */
export async function deliverBillingPhoneOtpSms(
  input: { to: string; code: string; expiresAt: string },
  options: { fetchImpl?: typeof fetch; config?: VobizConfig | null } = {},
): Promise<{ delivered: boolean; providerMessageId?: string | null }> {
  const config = options.config !== undefined ? options.config : readVobizConfig();
  if (!config) {
    throw new Error(
      "Vobiz OTP is not configured (for WhatsApp set VOBIZ_AUTH_ID, VOBIZ_AUTH_TOKEN, VOBIZ_WHATSAPP_CHANNEL_ID/VOBIZ_WHATSAPP_WABA_ID, VOBIZ_WHATSAPP_TEMPLATE_NAME; or for SMS set VOBIZ_FROM_NUMBER).",
    );
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VOBIZ_REQUEST_TIMEOUT_MS);

  try {
    const isWhatsApp = config.mode === "whatsapp";
    const url = isWhatsApp
      ? `${VOBIZ_API_BASE}/Account/${encodeURIComponent(config.authId)}/WhatsApp/Message/`
      : `${VOBIZ_API_BASE}/Account/${encodeURIComponent(config.authId)}/Sms/Message/`;

    const payload: Record<string, unknown> = isWhatsApp
      ? {
          to: input.to,
          type: "template",
          template: {
            name: config.templateName,
            language: { code: config.templateLang },
            category: "authentication",
            components: [
              {
                type: "body",
                parameters: [{ type: "text", text: input.code }],
              },
            ],
          },
          ...(config.channelId ? { channel_id: config.channelId } : { waba_id: config.wabaId }),
        }
      : {
          from: config.fromNumber,
          to: [input.to],
          text: config.smsTemplate.replaceAll("{code}", input.code),
          channel: "sms",
          tag: "otp",
          ...(config.dltEntityId ? { dltEntityId: config.dltEntityId } : {}),
          ...(config.dltHeaderId ? { dltHeaderId: config.dltHeaderId } : {}),
          ...(config.dltTemplateId ? { dltTemplateId: config.dltTemplateId } : {}),
        };

    const response = await fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-ID": config.authId,
        "X-Auth-Token": config.authToken,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Vobiz ${config.mode} OTP rejected request (HTTP ${response.status}).`);
    }
    const data = (await response.json().catch(() => null)) as {
      id?: string;
      meta_message_id?: string;
      status?: string;
      errorMessage?: string;
      meta_error_description?: string;
    } | null;
    if (data?.status === "failed") {
      throw new Error(data.meta_error_description || data.errorMessage || `Vobiz reported ${config.mode} OTP delivery failure.`);
    }
    const messageId = typeof data?.meta_message_id === "string" ? data.meta_message_id : typeof data?.id === "string" ? data.id : null;
    return { delivered: true, providerMessageId: messageId };
  } finally {
    clearTimeout(timer);
  }
}

export const defaultVobizOtpDelivery: BillingPhoneVerificationDelivery = (input) => deliverBillingPhoneOtpSms(input);
