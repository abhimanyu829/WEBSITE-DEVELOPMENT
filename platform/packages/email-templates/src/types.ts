export type EmailLayout = "transactional" | "security" | "admin-alert" | "otp" | "invoice" | "lifecycle" | "promotional" | "survey";

export interface EmailTemplateDefinition {
  templateKey: string;
  categoryKey: string;
  name: string;
  description: string;
  subjectLine: string;
  preheaderText: string;
  headline: string;
  subheadline: string;
  body: string;
  ctaText?: string;
  ctaUrlVariable?: string;
  layout: EmailLayout;
  variablesSchema: Record<string, { type: "string" | "number" | "boolean" | "url"; required?: boolean; description?: string }>;
  accent?: string;
  highlightRows?: string[];
}

export interface RenderEmailInput {
  htmlTemplate: string;
  plainTextTemplate?: string | null;
  subjectTemplate: string;
  preheaderTemplate?: string | null;
  variables: Record<string, unknown>;
}

export interface RenderedEmail {
  subject: string;
  preheader: string;
  html: string;
  text: string;
}
