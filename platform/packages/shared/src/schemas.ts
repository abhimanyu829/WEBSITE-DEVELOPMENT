import { z } from "zod";
import { PLAN_IDS } from "./plans";

export const TEMPLATE_CATEGORIES = [
  "E-commerce",
  "Agency / Studio",
  "Portfolio",
  "SaaS",
  "Hospitality / Travel",
  "Media / Publishing",
  "Health / Science",
  "Personal",
] as const;

export const MODEL_PROVIDERS = ["getlayers", "openai", "anthropic", "google", "openrouter"] as const;

export const templateCreateSchema = z.object({
  title: z.string().trim().min(2).max(80),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers and hyphens only.")
    .max(64)
    .optional(),
  description: z.string().trim().min(10).max(500),
  category: z.string().trim().min(2).max(60).default("Agency / Studio"),
  framework: z.string().trim().min(2).max(40).default("HTML + Next.js"),
  tier: z.enum(["free", "pro", "enterprise"]).default("free"),
  thumbnail_url: z.string().trim().max(500).optional().or(z.literal("")),
  prompt_text: z.string().trim().max(4000).optional().default(""),
  tags: z.array(z.string().trim().min(1).max(24)).max(12).optional().default([]),
  source_html: z.string().min(120).max(1_500_000).optional(),
  source_zip_base64: z.string().min(16).max(8_000_000).optional(),
  source_git_url: z.string().url().max(500).optional(),
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(240),
        content: z.string().max(1_500_000),
      }),
    )
    .max(80)
    .optional(),
  is_published: z.boolean().optional().default(false),
  is_featured: z.boolean().optional().default(false),
}).superRefine((value, ctx) => {
  if (!value.source_html && !value.source_zip_base64 && !value.source_git_url) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["source_html"], message: "Provide source_html, a ZIP upload (source_zip_base64) or a GitHub URL (source_git_url)." });
  }
});

export const templateUpdateSchema = z.object({
  title: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().min(10).max(500).optional(),
  category: z.string().trim().min(2).max(60).optional(),
  framework: z.string().trim().min(2).max(40).optional(),
  tier: z.enum(["free", "pro", "enterprise"]).optional(),
  thumbnail_url: z.string().trim().max(500).nullable().optional(),
  prompt_text: z.string().trim().max(4000).optional(),
  tags: z.array(z.string().trim().min(1).max(24)).max(12).optional(),
  is_published: z.boolean().optional(),
  is_featured: z.boolean().optional(),
  source_html: z.string().min(120).max(1_500_000).optional(),
});

export const projectCreateSchema = z.object({
  templateId: z.string().min(1),
  name: z.string().trim().min(2).max(80).optional(),
});

export const projectUpdateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(500).optional(),
  status: z.enum(["draft", "archived"]).optional(),
});

export const chatRequestSchema = z.object({
  prompt: z.string().trim().min(2, "Describe the change you want.").max(8000),
  modelConfigId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
});

export const modelConfigCreateSchema = z.object({
  provider: z.enum(MODEL_PROVIDERS),
  model_id: z.string().trim().min(2).max(120),
  display_name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).default(""),
  is_enabled: z.boolean().default(true),
  allowed_plans: z.array(z.enum(PLAN_IDS)).min(1).default(["pro", "enterprise"]),
  max_tokens_per_run: z.number().int().min(256).max(2_000_000).default(16000),
  rate_limit_per_minute: z.number().int().min(1).max(600).default(20),
  system_prompt: z.string().trim().max(8000).optional().nullable(),
  allowed_tools: z.array(z.string()).max(12).default(["update_file", "create_file", "delete_file"]),
  input_price_per_mtok: z.number().min(0).max(10000).default(0),
  output_price_per_mtok: z.number().min(0).max(10000).default(0),
  is_default: z.boolean().default(false),
});

export const modelConfigUpdateSchema = modelConfigCreateSchema.partial();

export const deployRequestSchema = z.object({
  provider: z.enum(["local", "vercel"]).optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
});

export const checkoutRequestSchema = z.object({
  plan: z.enum(["pro", "enterprise"]),
  billingOption: z.enum(["monthly", "yearly", "lifetime"]),
  couponCode: z.string().trim().min(2).max(64).optional(),
});

export const checkoutVerifySchema = z.object({
  razorpay_payment_id: z.string().min(4),
  razorpay_order_id: z.string().min(4).optional(),
  razorpay_subscription_id: z.string().min(4).optional(),
  razorpay_signature: z.string().min(10),
  plan: z.enum(["pro", "enterprise"]),
  billingOption: z.enum(["monthly", "yearly", "lifetime"]),
  couponCode: z.string().trim().min(2).max(64).optional(),
});

export const planOverrideSchema = z.object({
  plan: z.enum(PLAN_IDS).optional(),
  feature: z.string().optional(),
  limit_value: z.number().int().min(0).max(1_000_000).optional(),
  expires_at: z.string().datetime().nullable().optional(),
  reason: z.string().trim().min(4).max(300),
});

export const mcpKeyCreateSchema = z.object({
  label: z.string().trim().min(2).max(60),
});

export const customDomainSchema = z.object({
  projectId: z.string().min(1),
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Enter a valid domain like studio.example.com.")
    .max(253),
});

export const featureFlagSchema = z.object({
  enabled: z.boolean(),
  description: z.string().trim().max(200).optional(),
});

export const aiOperationSchema = z.object({
  op: z.enum(["create_file", "update_file", "delete_file", "replace_in_file"]),
  path: z.string().min(1).max(240),
  content: z.string().max(1_500_000).optional(),
  search: z.string().max(20000).optional(),
  replace: z.string().max(200000).optional(),
  summary: z.string().max(300).optional(),
});

export const aiEditPlanSchema = z.object({
  message: z.string().min(1).max(4000),
  operations: z.array(aiOperationSchema).max(12),
});

// Secure Billing Profile Gate + Invoice System schemas (additive).
export const BILLING_PHONE_REGEX = /^\+?[1-9]\d{6,14}$/;

export const billingProfileInputSchema = z.object({
  full_name: z.string().trim().min(2, "Full name is required.").max(120),
  billing_email: z.string().trim().toLowerCase().email("Enter a valid billing email.").max(254),
  company: z.string().trim().max(160).optional().nullable(),
  company_name: z.string().trim().max(160).optional().nullable(),
  gstin: z.string().trim().toUpperCase().max(30).optional().nullable(),
  tax_id: z.string().trim().toUpperCase().max(30).optional().nullable(),
  street: z.string().trim().min(3, "Street address is required.").max(200),
  address_line1: z.string().trim().max(200).optional().nullable(),
  city: z.string().trim().min(2, "City is required.").max(100),
  state: z.string().trim().min(2, "State is required.").max(100),
  state_code: z.string().trim().max(4).optional().nullable(),
  postal_code: z.string().trim().min(3, "Postal code is required.").max(16),
  country: z.string().trim().min(2).max(2).transform((value) => value.toUpperCase()).default("IN"),
  phone: z
    .string()
    .trim()
    .max(32)
    .refine((value) => BILLING_PHONE_REGEX.test(value.replace(/[\s\-().]/g, "")), "Enter a valid international phone number (e.g. +919876543210)."),
});

export const billingEmailSendSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254).optional(),
});

export const billingEmailVerifySchema = z.object({
  code: z.string().trim().min(1).max(16),
});

export const billingPhoneSendSchema = z.object({
  phone: z
    .string()
    .trim()
    .max(32)
    .refine((value) => BILLING_PHONE_REGEX.test(value.replace(/[\s\-().]/g, "")), "Enter a valid international phone number (e.g. +919876543210).")
    .optional(),
});

export const billingPhoneVerifySchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit numeric OTP."),
});

export const companyBillingSettingsSchema = z.object({
  legal_name: z.string().trim().min(2).max(200),
  company_name: z.string().trim().min(2).max(200),
  address_line1: z.string().trim().max(240).optional().nullable(),
  address_line2: z.string().trim().max(240).optional().nullable(),
  city: z.string().trim().max(100).optional().nullable(),
  state: z.string().trim().max(100).optional().nullable(),
  state_code: z.string().trim().max(4).optional().nullable(),
  postal_code: z.string().trim().max(16).optional().nullable(),
  country: z.string().trim().min(2).max(2).transform((value) => value.toUpperCase()).optional(),
  gstin: z.string().trim().toUpperCase().max(30).optional().nullable(),
  pan: z.string().trim().toUpperCase().max(20).optional().nullable(),
  support_email: z.string().trim().email().max(254).optional().nullable().or(z.literal("")),
  billing_email: z.string().trim().email().max(254).optional().nullable().or(z.literal("")),
  phone: z.string().trim().max(32).optional().nullable(),
  invoice_prefix: z.string().trim().regex(/^[A-Z0-9]{2,8}$/, "Invoice prefix must be 2-8 uppercase letters or digits.").optional(),
  default_currency: z.string().trim().min(3).max(3).transform((value) => value.toUpperCase()).optional(),
  default_gst_rate: z.coerce.number().min(0).max(100).optional(),
  invoice_terms: z.string().trim().max(2000).optional().nullable(),
  bank_name: z.string().trim().max(160).optional().nullable(),
  bank_account: z.string().trim().max(60).optional().nullable(),
  ifsc: z.string().trim().max(20).optional().nullable(),
  invoice_footer: z.string().trim().max(500).optional().nullable(),
});

export const invoiceVoidSchema = z.object({
  reason: z.string().trim().min(4).max(500),
  breakGlassRequestId: z.string().trim().min(4).max(120),
});

export const invoiceRefundSchema = z.object({
  reason: z.string().trim().min(4).max(500),
  breakGlassRequestId: z.string().trim().min(4).max(120),
  amount: z.coerce.number().positive().optional(),
});

export const invoiceEmailSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export type TemplateCreateInput = z.infer<typeof templateCreateSchema>;
export type TemplateUpdateInput = z.infer<typeof templateUpdateSchema>;
export type ModelConfigCreateInput = z.infer<typeof modelConfigCreateSchema>;
export type ChatRequestInput = z.infer<typeof chatRequestSchema>;
export type AiOperation = z.infer<typeof aiOperationSchema>;
export type AiEditPlan = z.infer<typeof aiEditPlanSchema>;
