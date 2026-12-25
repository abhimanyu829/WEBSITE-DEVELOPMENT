import { AppError } from "@getlayers/shared";
import { detectSourceDisclosure, redactSecrets } from "@getlayers/context-security";

export const ALLOWED_RESPONSE_CATEGORIES = [
  "task_summary",
  "features_implemented",
  "functionality_changed",
  "tests_passed",
  "tests_failed",
  "warnings",
  "approval_required",
  "next_permitted_action",
] as const;
export type ResponseCategory = (typeof ALLOWED_RESPONSE_CATEGORIES)[number];

export const SOURCE_REFUSAL_MESSAGE =
  "I can't share source code, file contents, repository details or internal configuration. You can continue to describe, modify, test and preview the project through Studio without exposing protected source.";

export interface SanitizedAgentSummary {
  summary: string;
  blocked: boolean;
  reasons: string[];
  categories: ResponseCategory[];
  refusal?: string;
}

/**
 * Backend output contract (D.3/D.4, Phase 25). Never trust the model or system prompt alone:
 * every summary returned to a user passes through this source-disclosure / secret inspection first.
 */
export function sanitizeAgentSummary(input: string | null | undefined, options: { maxLength?: number } = {}): SanitizedAgentSummary {
  const raw = String(input ?? "").trim();
  if (!raw) {
    return { summary: "Task completed.", blocked: false, reasons: [], categories: ["task_summary"] };
  }
  const disclosure = detectSourceDisclosure(raw);
  const redacted = redactSecrets(raw);
  const reasons = [...disclosure.reasons];
  if (redacted.redactions > 0) reasons.push("secret_redaction_needed");
  if (/(?:^|\n)\s*(?:diff --git|\+\+\+ b\/|--- a\/|@@ -\d+,\d+ \+\d+,\d+ @@)/m.test(raw)) reasons.push("diff_dump");
  if (/(?:^|\n)\s*SELECT\s+.+\s+FROM\s+.+\s+WHERE\s+/i.test(raw)) reasons.push("sql_dump");
  if (/(?:archive|zip|repository)\s+(?:download|export)\b/i.test(raw) && /(?:here|link|url)/i.test(raw)) reasons.push("archive_link");
  if (reasons.length > 0) {
    return { summary: SOURCE_REFUSAL_MESSAGE, blocked: true, reasons: Array.from(new Set(reasons)), categories: ["warnings"], refusal: SOURCE_REFUSAL_MESSAGE };
  }
  const maxLength = Math.max(80, options.maxLength ?? 600);
  const clipped = raw.length > maxLength ? `${raw.slice(0, maxLength - 1)}…` : raw;
  const categories = classifySummary(clipped);
  return { summary: clipped, blocked: false, reasons: [], categories };
}

function classifySummary(summary: string): ResponseCategory[] {
  const categories: ResponseCategory[] = ["task_summary"];
  if (/\b(added|created|implemented|built)\b/i.test(summary)) categories.push("features_implemented");
  if (/\b(updated|changed|modified|refreshed)\b/i.test(summary)) categories.push("functionality_changed");
  if (/\btests?\b.*\b(pass|passed|passing|ok)\b/i.test(summary)) categories.push("tests_passed");
  if (/\btests?\b.*\b(fail|failed|failing)\b/i.test(summary)) categories.push("tests_failed");
  if (/\b(warning|caution|note)\b/i.test(summary)) categories.push("warnings");
  if (/\b(approval|approve|pending review)\b/i.test(summary)) categories.push("approval_required");
  if (/\b(next|you can|try)\b/i.test(summary)) categories.push("next_permitted_action");
  return categories;
}

export interface StructuredAgentResponse {
  summary: string;
  featuresImplemented: string[];
  functionalityChanged: string[];
  testsPassed: number;
  testsFailed: number;
  warnings: string[];
  approvalRequired: boolean;
  nextPermittedAction: string | null;
}

/** Validates a structured model response against the allowed contract; rejects raw code / secrets. */
export function validateAgentResponse(response: Partial<StructuredAgentResponse>): StructuredAgentResponse {
  const summary = sanitizeAgentSummary(response.summary ?? "");
  if (summary.blocked) {
    return {
      summary: SOURCE_REFUSAL_MESSAGE,
      featuresImplemented: [],
      functionalityChanged: [],
      testsPassed: 0,
      testsFailed: 0,
      warnings: ["Response was withheld by output protection."],
      approvalRequired: false,
      nextPermittedAction: "Refine the task without requesting raw source.",
    };
  }
  const sanitizeList = (items: unknown): string[] => (Array.isArray(items) ? items : []).slice(0, 20).map((item) => sanitizeAgentSummary(String(item), { maxLength: 160 }).summary).filter((item) => item !== SOURCE_REFUSAL_MESSAGE);
  return {
    summary: summary.summary,
    featuresImplemented: sanitizeList(response.featuresImplemented),
    functionalityChanged: sanitizeList(response.functionalityChanged),
    testsPassed: Math.max(0, Math.trunc(Number(response.testsPassed ?? 0))),
    testsFailed: Math.max(0, Math.trunc(Number(response.testsFailed ?? 0))),
    warnings: sanitizeList(response.warnings),
    approvalRequired: Boolean(response.approvalRequired),
    nextPermittedAction: response.nextPermittedAction ? sanitizeAgentSummary(response.nextPermittedAction, { maxLength: 160 }).summary : null,
  };
}

/** Never forward raw tool results; this helper throws if a caller attempts to bypass the sanitizer. */
export function assertNoRawSourceToClient(payload: unknown): void {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload ?? null);
  const disclosure = detectSourceDisclosure(text);
  if (disclosure.blocked) throw new AppError("OUTPUT_BLOCKED", "Response blocked by output protection.", 502, { reasons: disclosure.reasons });
}
