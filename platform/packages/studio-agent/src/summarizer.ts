import type { StudioVerification } from "./verifier";

export function sanitizeUserSummary(text: string): string {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, "[source omitted]")
    .replace(/<script[\s\S]*?<\/script>/gi, "[script omitted]")
    .replace(/(?:api[_-]?key|secret|password|token)\s*[:=]\s*\S+/gi, "[secret omitted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1200);
}

export function verificationBadge(verification: StudioVerification): string {
  const build = verification.buildOk ? "Build \u2713" : "Build \u2717";
  const preview = verification.visionChecks.passed ? "Preview \u2713" : "Preview \u2717";
  const tests = verification.smokeTests.every((check) => check.passed) ? "Tests \u2713" : "Tests \u2717";
  return `${build} \u00b7 ${preview} \u00b7 ${tests}`;
}

export function buildUserSummary(input: {
  summary: string;
  changedPaths: string[];
  verification: StudioVerification;
  recovered?: boolean;
}): string {
  const base = sanitizeUserSummary(input.summary || (input.changedPaths.length > 0 ? `Updated ${input.changedPaths.join(", ")}.` : "No files were changed."));
  const badge = verificationBadge(input.verification);
  const recoveredNote = input.recovered ? " Workspace was restarted and the edit was retried successfully." : "";
  return `${base}${recoveredNote} ${badge}`.trim();
}

export function buildFailureUserMessage(verification: StudioVerification | null, fallback = "The edit could not be completed."): string {
  if (!verification) return fallback;
  if (verification.failedReasons.length === 0) return fallback;
  return `The edit could not be completed: ${verification.failedReasons.slice(0, 2).join(" ")}`.slice(0, 500);
}
