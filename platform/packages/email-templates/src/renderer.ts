import type { RenderEmailInput, RenderedEmail } from "./types";

const HTML_ESCAPE = /[&<>"']/g;
const ESCAPE_MAP: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(HTML_ESCAPE, (char) => ESCAPE_MAP[char] ?? char);
}

export function interpolate(template: string, variables: Record<string, unknown>, options: { escape?: boolean } = {}): string {
  const escape = options.escape !== false;
  return template.replace(/\{\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}\}|\{\{\s*([A-Za-z0-9_.-]+)(?:\s*\|\s*([^}]*))?\s*\}\}/g, (_match, rawKey: string | undefined, key: string | undefined, fallback: string | undefined) => {
    const resolvedKey = String(rawKey ?? key ?? "");
    const parts = resolvedKey.split(".");
    let value: unknown = variables;
    for (const part of parts) {
      if (value && typeof value === "object" && part in (value as Record<string, unknown>)) value = (value as Record<string, unknown>)[part];
      else {
        value = undefined;
        break;
      }
    }
    if (value === undefined || value === null || value === "") value = fallback !== undefined ? fallback.trim() : "";
    const text = value instanceof Date ? value.toISOString() : String(value);
    return rawKey ? text : escape ? escapeHtml(text) : text;
  });
}

export function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => `${label.replace(/<[^>]+>/g, "").trim()} (${href})`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|tr|li|table)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function renderEmail(input: RenderEmailInput): RenderedEmail {
  const variables = input.variables;
  const subject = interpolate(input.subjectTemplate, variables, { escape: false }).replace(/[\r\n]+/g, " ").trim();
  const preheader = interpolate(input.preheaderTemplate ?? "", variables, { escape: false }).slice(0, 140);
  const withDefaults: Record<string, unknown> = {
    company_name: "ABHIBHIDEVELOPER",
    company_legal_name: "ABHIBHIDEVELOPER Technologies",
    company_address: "ABHIBHIDEVELOPER Studio, India",
    app_url: "https://app.abhibhideveloper.tech",
    recipient_name: "there",
    year: new Date().getUTCFullYear(),
    ...variables,
    preheader_text: preheader,
  };
  let html = interpolate(input.htmlTemplate, withDefaults, { escape: true });
  const hiddenPreheader = `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#ffffff;">${escapeHtml(preheader)}</div>`;
  if (!/display:none;max-height:0/.test(html.slice(0, 2000))) {
    if (/<body[^>]*>/i.test(html)) html = html.replace(/<body([^>]*)>/i, `<body$1>${hiddenPreheader}`);
    else html = `${hiddenPreheader}${html}`;
  }
  const plainTemplate = input.plainTextTemplate && input.plainTextTemplate.trim().length > 0 ? input.plainTextTemplate : null;
  const text = plainTemplate ? interpolate(plainTemplate, withDefaults, { escape: false }).trim() : htmlToPlainText(html);
  return { subject, preheader, html, text };
}

export interface AccessibilityReport {
  passed: boolean;
  issues: string[];
  checks: Record<string, boolean>;
  byteSize: number;
}

export function checkEmailAccessibility(html: string, options: { marketing?: boolean } = {}): AccessibilityReport {
  const issues: string[] = [];
  const checks: Record<string, boolean> = {};
  checks.doctype = /<!doctype html>/i.test(html);
  if (!checks.doctype) issues.push("Missing HTML5 doctype for consistent rendering.");
  checks.lang = /<html[^>]*\blang=/i.test(html);
  if (!checks.lang) issues.push("Missing lang attribute on <html>.");
  checks.darkMode = /prefers-color-scheme\s*:\s*dark/i.test(html);
  if (!checks.darkMode) issues.push("Missing prefers-color-scheme dark-mode styles.");
  checks.responsive = /width:100%|max-width:600px/i.test(html);
  if (!checks.responsive) issues.push("Missing mobile responsive container styles.");
  checks.altText = !/<img\b(?![^>]*\balt=)[^>]*>/i.test(html);
  if (!checks.altText) issues.push("An image is missing alt text.");
  checks.semanticHeadings = /<h1\b/i.test(html);
  if (!checks.semanticHeadings) issues.push("Missing an H1 heading.");
  if (options.marketing) {
    checks.unsubscribe = /unsubscribe/i.test(html);
    if (!checks.unsubscribe) issues.push("Marketing email is missing an unsubscribe link.");
    checks.physicalAddress = /company_address|address/i.test(html);
    if (!checks.physicalAddress) issues.push("Marketing email is missing a physical address footer.");
  }
  const byteSize = Buffer.byteLength(html, "utf8");
  checks.sizeUnder102kb = byteSize <= 102 * 1024;
  if (!checks.sizeUnder102kb) issues.push("Email HTML exceeds 102KB and may be clipped by Gmail.");
  return { passed: issues.length === 0, issues, checks, byteSize };
}
