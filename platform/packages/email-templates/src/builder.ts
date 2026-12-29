import type { EmailLayout, EmailTemplateDefinition } from "./types";

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
const GRADIENT = "linear-gradient(135deg,#667eea 0%,#764ba2 100%)";

export function buildPremiumHtml(input: {
  layout: EmailLayout;
  headline: string;
  subheadline: string;
  body: string;
  ctaText?: string;
  ctaUrlVariable?: string;
  accent?: string;
  highlightRows?: string[];
  includeUnsubscribe: boolean;
}): string {
  const accent = input.accent ?? "#667eea";
  const headerBg = input.layout === "admin-alert" ? "#b91c1c" : input.layout === "security" ? "#991b1b" : GRADIENT;
  const banner = input.layout === "security" || input.layout === "admin-alert"
    ? `<tr><td style="padding:0 32px 8px;"><div role="alert" style="background:#fef2f2;border-left:4px solid #dc2626;color:#7f1d1d;padding:12px 16px;border-radius:8px;font-size:14px;line-height:1.5;">${input.subheadline}</div></td></tr>`
    : `<tr><td style="padding:0 32px 8px;text-align:center;"><p style="margin:0;font-size:16px;line-height:1.6;color:#6b7280;">${input.subheadline}</p></td></tr>`;
  const otp = input.layout === "otp"
    ? `<tr><td style="padding:24px 32px 8px;text-align:center;"><div style="display:inline-block;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:16px;padding:20px 34px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:34px;font-weight:700;letter-spacing:10px;color:#4c1d95;" role="text" aria-label="Verification code">{{code}}</div><p style="margin:14px 0 0;color:#6b7280;font-size:13px;">Expires at {{expires_at}}. If you did not request this, ignore this email.</p></td></tr>`
    : "";
  const rows = (input.highlightRows ?? [])
    .map((row) => {
      const [label, value] = row.split(":").map((part) => part.trim());
      const val = row.includes(":") ? `{{${value}}}` : `{{${label}}}`;
      return `<tr><td style="padding:9px 12px;border-bottom:1px solid #e5e7eb;color:#6b7280;font-size:13px;">${label}</td><td style="padding:9px 12px;border-bottom:1px solid #e5e7eb;color:#111827;font-weight:600;text-align:right;font-size:13px;">${val}</td></tr>`;
    })
    .join("");
  const details = rows
    ? `<tr><td style="padding:8px 32px 8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#f9fafb;border-radius:10px;border:1px solid #e5e7eb;">${rows}</table></td></tr>`
    : "";
  const features = input.layout === "promotional"
    ? `<tr><td style="padding:8px 32px 12px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td width="33%" valign="top" style="padding:8px;"><div style="background:#f5f3ff;border-radius:10px;padding:14px;"><strong style="color:#4c1d95;font-size:14px;">{{feature_1_title|Fast setup}}</strong><p style="margin:6px 0 0;color:#6b7280;font-size:12px;">{{feature_1_body|Launch in minutes with a guided flow.}}</p></div></td>
<td width="33%" valign="top" style="padding:8px;"><div style="background:#eff6ff;border-radius:10px;padding:14px;"><strong style="color:#1e40af;font-size:14px;">{{feature_2_title|Team ready}}</strong><p style="margin:6px 0 0;color:#6b7280;font-size:12px;">{{feature_2_body|Roles, audit logs and collaboration included.}}</p></div></td>
<td width="33%" valign="top" style="padding:8px;"><div style="background:#ecfdf5;border-radius:10px;padding:14px;"><strong style="color:#065f46;font-size:14px;">{{feature_3_title|Secure by design}}</strong><p style="margin:6px 0 0;color:#6b7280;font-size:12px;">{{feature_3_body|Encrypted vaults and isolated execution.}}</p></div></td>
</tr></table></td></tr>`
    : "";
  const cta = input.ctaText
    ? `<tr><td align="center" style="padding:8px 32px 36px;"><a href="{{${input.ctaUrlVariable ?? "cta_url"}}}" role="button" aria-label="${input.ctaText}" style="display:inline-block;padding:14px 34px;background-color:${accent};background-image:${input.layout === "admin-alert" ? "linear-gradient(135deg,#dc2626,#991b1b)" : GRADIENT};color:#ffffff;text-decoration:none;border-radius:8px;font-weight:700;font-size:16px;min-height:44px;line-height:20px;box-sizing:border-box;">${input.ctaText}</a></td></tr>`
    : "";
  const unsubscribe = input.includeUnsubscribe
    ? `<p style="margin:10px 0 0;font-size:12px;color:#6b7280;"><a href="{{unsubscribe_url}}" style="color:#6b7280;text-decoration:underline;">Unsubscribe</a> &middot; <a href="{{preferences_url}}" style="color:#6b7280;text-decoration:underline;">Email preferences</a></p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${input.headline}</title>
<style>
@media (prefers-color-scheme: dark) {
  .email-bg { background:#0b0b0d !important; }
  .email-card { background:#141418 !important; border-color:#2a2a33 !important; }
  .email-headline { color:#f5f5f5 !important; }
  .email-body { color:#d4d4d8 !important; }
  .email-muted { color:#a1a1aa !important; }
  .email-footer { background:#101014 !important; color:#a1a1aa !important; }
}
@media only screen and (max-width:620px) { .email-card { width:100% !important; } .email-pad { padding-left:18px !important; padding-right:18px !important; } }
</style>
</head>
<body class="email-bg" style="margin:0;padding:0;background-color:#f3f4f6;font-family:${FONT};-webkit-text-size-adjust:100%;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f3f4f6;padding:24px 10px;">
<tr><td align="center">
<table role="presentation" class="email-card" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e5e7eb;box-shadow:0 12px 32px rgba(15,23,42,0.08);">
<tr><td class="email-pad" style="background-color:${accent};background-image:${headerBg};padding:28px 32px;text-align:center;">
<img src="{{logo_url|https://app.abhibhideveloper.tech/icon.png}}" alt="{{company_name}}" width="36" height="36" style="display:inline-block;border-radius:8px;background:#ffffff;padding:4px;vertical-align:middle;">
<span style="color:#ffffff;font-size:17px;font-weight:700;letter-spacing:0.02em;margin-left:10px;vertical-align:middle;">{{company_name}}</span>
</td></tr>
<tr><td class="email-pad" style="padding:36px 32px 14px;text-align:${input.layout === "security" || input.layout === "admin-alert" ? "left" : "center"};">
<h1 class="email-headline" style="margin:0;font-size:27px;line-height:1.25;font-weight:700;color:#111827;">${input.headline}</h1>
</td></tr>
${banner}
${otp}
${details}
${features}
<tr><td class="email-pad email-body" style="padding:8px 32px 12px;color:#374151;font-size:15px;line-height:1.7;">${input.body}</td></tr>
${cta}
<tr><td class="email-footer email-pad" style="padding:22px 32px;background-color:#f9fafb;text-align:center;font-size:12px;line-height:1.7;color:#6b7280;border-top:1px solid #e5e7eb;">
<p class="email-muted" style="margin:0;color:#6b7280;">{{company_legal_name}} &middot; Address: {{company_address}}</p>
${unsubscribe}
<p class="email-muted" style="margin:10px 0 0;color:#9ca3af;">You received this email because of an account, billing or security event associated with {{recipient_email_domain|your account}}.</p>
</td></tr>
</table>
</td></tr></table>
</body>
</html>`;
}

export function buildPremiumText(input: {
  headline: string;
  subheadline: string;
  body: string;
  ctaText?: string;
  ctaUrlVariable?: string;
  includeUnsubscribe: boolean;
}): string {
  return [
    "{{recipient_name}},",
    "",
    input.headline,
    input.subheadline,
    "",
    input.body.replace(/<[^>]+>/g, ""),
    input.ctaText ? `${input.ctaText}: {{${input.ctaUrlVariable ?? "cta_url"}}}` : "",
    "",
    "{{company_legal_name}}",
    "{{company_address}}",
    input.includeUnsubscribe ? "Unsubscribe: {{unsubscribe_url}}\nEmail preferences: {{preferences_url}}" : "",
  ].filter((line) => line !== undefined).join("\n").replace(/\{\{([A-Za-z0-9_]+)\}\}/g, "{{$1}}");
}

export function buildTemplateFromDefinition(def: EmailTemplateDefinition): { html: string; text: string } {
  const marketing = ["marketing", "promo", "survey"].includes(def.categoryKey);
  const html = buildPremiumHtml({
    layout: def.layout,
    headline: def.headline,
    subheadline: def.subheadline,
    body: def.body,
    ...(def.ctaText ? { ctaText: def.ctaText } : {}),
    ...(def.ctaUrlVariable ? { ctaUrlVariable: def.ctaUrlVariable } : {}),
    ...(def.accent ? { accent: def.accent } : {}),
    ...(def.highlightRows ? { highlightRows: def.highlightRows } : {}),
    includeUnsubscribe: marketing,
  });
  const text = buildPremiumText({
    headline: def.headline,
    subheadline: def.subheadline,
    body: def.body,
    ...(def.ctaText ? { ctaText: def.ctaText } : {}),
    ...(def.ctaUrlVariable ? { ctaUrlVariable: def.ctaUrlVariable } : {}),
    includeUnsubscribe: marketing,
  });
  return { html, text };
}
