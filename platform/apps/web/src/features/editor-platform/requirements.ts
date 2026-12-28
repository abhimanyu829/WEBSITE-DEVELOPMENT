import { getStore, nowIso } from "@getlayers/db";
import type { AuthContext } from "@getlayers/shared";
import { requireEditorProject } from "./access";

export interface ExtractedRequirement {
  index: number;
  description: string;
  action: boolean;
  keywords: string[];
}

export interface RequirementVerificationEvidence {
  status: "succeeded" | "failed" | "blocked" | "partial" | "cancelled" | "unknown";
  verificationOk: boolean | null;
  buildOk: boolean | null;
  previewOk: boolean | null;
  testsOk: boolean | null;
  failureReason?: string | null;
  changedPaths: string[];
  changedContents?: Array<{ path: string; before: string | null; after: string | null; summary?: string }>;
  summary?: string | null;
}

export interface RequirementView {
  id: string;
  runId: string;
  requirementIndex: number;
  description: string;
  targetFiles: string[];
  plannedChanges: Array<Record<string, unknown>>;
  actualChanges: Array<Record<string, unknown>>;
  verificationMethod: string | null;
  verificationStatus: "pending" | "passed" | "failed" | "not_verified" | "skipped";
  verificationDetail: string | null;
  passed: boolean;
  createdAt: string;
  updatedAt: string;
}

const ACTION_VERBS = /\b(add|create|change|make|update|remove|delete|fix|rename|move|set|use|hide|show|implement|build|write|refactor|improve|replace|insert|configure|enable|disable|ensure|connect|style|design|generate|install|migrate|test)\b/i;
const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "onto", "make", "change", "update", "please", "should", "would", "could", "have", "has", "are", "was", "were", "add", "create", "remove", "delete", "fix", "use", "set", "also", "then", "other", "name", "what", "when", "where", "which", "them", "they", "your", "our", "its", "it's", "let", "can", "will", "not", "but", "all", "any", "new", "page", "section", "website", "site",
]);

function splitPrompt(prompt: string): string[] {
  const normalized = String(prompt ?? "").replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (!normalized) return [];
  const chunks: string[] = [];
  for (const rawLine of normalized.split(/\n+/)) {
    const line = rawLine.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim();
    if (!line) continue;
    for (const sentence of line.split(/(?<=[.!?])\s+/)) {
      const trimmedSentence = sentence.trim();
      if (!trimmedSentence) continue;
      // Split compound clauses only when the next clause starts with an action verb,
      // so phrases like "black and white" stay together.
      const clauses = trimmedSentence.split(
        /(?:;\s*|,\s*(?:and|then|also|plus)\s+|\s+(?:and\s+then|and|then|also|plus)\s+(?=(?:please\s+)?(?:add|create|change|make|update|remove|delete|fix|rename|move|set|use|hide|show|implement|build|write|refactor|improve|replace|insert|configure|enable|disable|ensure|connect|style|design|generate|install|migrate|test)\b))/i,
      );
      for (const clause of clauses) {
        const clean = clause.trim().replace(/^(?:and|then|also|plus)\s+/i, "").replace(/[;,.]+$/g, "").trim();
        if (clean.length >= 2) chunks.push(clean.slice(0, 500));
      }
    }
  }
  return chunks;
}

export function extractRequirementKeywords(description: string): string[] {
  const tokens = description
    .toLowerCase()
    .replace(/[^a-z0-9_#./-]+/g, " ")
    .split(/\s+/)
    .map((token) => token.replace(/^[-./]+|[-./]+$/g, ""))
    .filter((token) => token.length >= 3 && !STOPWORDS.has(token) && !/^\d+$/.test(token));
  return Array.from(new Set(tokens)).slice(0, 12);
}

export function extractRequirements(prompt: string): ExtractedRequirement[] {
  const chunks = splitPrompt(prompt);
  const out: ExtractedRequirement[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    const key = chunk.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      index: out.length,
      description: chunk,
      action: ACTION_VERBS.test(chunk),
      keywords: extractRequirementKeywords(chunk),
    });
    if (out.length >= 12) break;
  }
  return out;
}

function statusLabel(value: unknown, fallback: "pending" | "passed" | "failed" | "not_verified" | "skipped"): RequirementView["verificationStatus"] {
  return value === "pending" || value === "passed" || value === "failed" || value === "not_verified" || value === "skipped" ? value : fallback;
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function rowToView(row: Record<string, unknown>): RequirementView {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    requirementIndex: Number(row.requirement_index ?? 0),
    description: String(row.description ?? ""),
    targetFiles: Array.isArray(row.target_files) ? row.target_files.filter((v): v is string => typeof v === "string") : [],
    plannedChanges: Array.isArray(row.planned_changes) ? (row.planned_changes.filter((v) => v && typeof v === "object") as Array<Record<string, unknown>>) : [],
    actualChanges: Array.isArray(row.actual_changes) ? (row.actual_changes.filter((v) => v && typeof v === "object") as Array<Record<string, unknown>>) : [],
    verificationMethod: typeof row.verification_method === "string" ? row.verification_method : null,
    verificationStatus: statusLabel(row.verification_status, "pending"),
    verificationDetail: typeof row.verification_detail === "string" ? row.verification_detail : null,
    passed: row.passed === true,
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? row.created_at ?? ""),
  };
}

function buildDetail(evidence: RequirementVerificationEvidence, extra: string): string {
  const parts: string[] = [];
  if (evidence.buildOk !== null) parts.push(`Build ${evidence.buildOk ? "passed" : "failed"}`);
  if (evidence.previewOk !== null) parts.push(`Preview ${evidence.previewOk ? "passed" : "failed"}`);
  if (evidence.testsOk !== null) parts.push(`Tests ${evidence.testsOk ? "passed" : "failed"}`);
  if (extra) parts.push(extra);
  return parts.join("; ").slice(0, 400) || "Verified by Studio.";
}

/**
 * Persists a requirement ledger for a run. Each requirement is verified from
 * real edit/verification evidence only; when there is no evidence a
 * requirement is marked failed/not_verified rather than claimed complete.
 */
export async function recordRequirementLedger(input: {
  auth: AuthContext;
  projectId: string;
  runId: string;
  prompt: string;
  evidence: RequirementVerificationEvidence;
}): Promise<RequirementView[]> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const store = getStore();
  const requirements = extractRequirements(input.prompt);
  if (requirements.length === 0) return [];
  await store.deleteRows("editor_task_requirements", { org_id: input.auth.orgId, project_id: project.id, run_id: input.runId });
  const changedPaths = input.evidence.changedPaths.filter((path) => path.length > 0);
  const afterCorpus = input.evidence.changedContents
    ?.map((change) => `${change.path}\n${change.after ?? ""}\n${change.summary ?? ""}`)
    .join("\n")
    .toLowerCase() ?? "";
  const recorded: RequirementView[] = [];
  for (const requirement of requirements) {
    const relatedChangedPaths = changedPaths.filter((path) => requirement.keywords.some((keyword) => path.toLowerCase().includes(keyword)));
    const targetFiles = (relatedChangedPaths.length > 0 ? relatedChangedPaths : changedPaths).slice(0, 8);
    let verificationStatus: RequirementView["verificationStatus"] = "not_verified";
    let verificationMethod = "studio_verification";
    let detail = "";
    let passed = false;

    if (input.evidence.status === "blocked") {
      verificationStatus = "failed";
      detail = `Blocked by policy: ${(input.evidence.failureReason ?? "request was refused").slice(0, 240)}`;
    } else if (input.evidence.status === "cancelled") {
      verificationStatus = "failed";
      detail = "Run was cancelled before verification completed.";
    } else if (input.evidence.status === "failed" || input.evidence.verificationOk === false || input.evidence.buildOk === false) {
      verificationStatus = "failed";
      detail = buildDetail(input.evidence, input.evidence.failureReason ? `Failed: ${input.evidence.failureReason.slice(0, 200)}` : "Verification did not pass.");
    } else if (input.evidence.verificationOk === true) {
      if (changedPaths.length === 0) {
        if (requirement.action) {
          verificationStatus = "failed";
          detail = buildDetail(input.evidence, "No files changed; the requested change was not applied.");
        } else {
          verificationStatus = "passed";
          passed = true;
          detail = buildDetail(input.evidence, "No edit required; verified against current project state.");
        }
      } else if (input.evidence.changedContents) {
        const localHits = requirement.keywords.filter((keyword) => afterCorpus.includes(keyword.toLowerCase()));
        const pathHits = requirement.keywords.filter((keyword) => targetFiles.some((path) => path.toLowerCase().includes(keyword.toLowerCase())));
        const matched = [...new Set([...localHits, ...pathHits])];
        if (matched.length > 0) {
          verificationStatus = "passed";
          passed = true;
          detail = buildDetail(input.evidence, `Matched edited files/content for: ${matched.slice(0, 5).join(", ")}.`);
        } else if (changedPaths.length > 0 && requirement.keywords.length === 0) {
          verificationStatus = "passed";
          passed = true;
          detail = buildDetail(input.evidence, "Verified after multi-file edit.");
        } else {
          verificationStatus = "not_verified";
          passed = false;
          detail = buildDetail(input.evidence, "Edit succeeded overall, but no requirement-specific evidence matched this clause.");
        }
      } else {
        verificationStatus = "passed";
        passed = true;
        detail = buildDetail(input.evidence, "Verified after edit.");
      }
    } else {
      verificationStatus = "not_verified";
      detail = "No verification result was available for this requirement.";
    }

    if (!input.evidence.verificationOk && input.evidence.status === "succeeded") {
      verificationStatus = "not_verified";
      passed = false;
      detail = "Edit reported success without a passing verification result.";
    }

    const inserted = await store.insertRow("editor_task_requirements", {
      org_id: input.auth.orgId,
      project_id: project.id,
      run_id: input.runId,
      user_id: input.auth.userId,
      requirement_index: requirement.index,
      description: requirement.description,
      target_files: targetFiles,
      planned_changes: targetFiles.map((path) => ({ path, change: "modify" })),
      actual_changes: targetFiles.map((path) => ({ path, change: "applied" })),
      verification_method: verificationMethod,
      verification_status: verificationStatus,
      verification_detail: detail,
      passed,
      updated_at: nowIso(),
    });
    recorded.push(rowToView(inserted));
  }
  return recorded;
}

export async function listRunRequirements(auth: AuthContext, projectId: string, runId?: string | null): Promise<RequirementView[]> {
  const { project } = await requireEditorProject(auth, projectId);
  const store = getStore();
  const filter: Record<string, unknown> = { org_id: auth.orgId, project_id: project.id };
  if (runId) filter.run_id = String(runId).slice(0, 160);
  const rows = await store.list<Record<string, unknown>>("editor_task_requirements", filter, { orderBy: "created_at", ascending: false, limit: 300 });
  const grouped = new Map<string, RequirementView[]>();
  for (const row of rows) {
    const view = rowToView(row);
    const list = grouped.get(view.runId) ?? [];
    list.push(view);
    grouped.set(view.runId, list);
  }
  const out: RequirementView[] = [];
  for (const list of grouped.values()) {
    list.sort((a, b) => a.requirementIndex - b.requirementIndex);
    out.push(...list);
  }
  return out;
}

export function summarizeRequirementLedger(requirements: RequirementView[]): { total: number; passed: number; failed: number; notVerified: number; pending: number; allPassed: boolean } {
  let passed = 0;
  let failed = 0;
  let notVerified = 0;
  let pending = 0;
  for (const requirement of requirements) {
    if (requirement.passed && requirement.verificationStatus === "passed") passed += 1;
    else if (requirement.verificationStatus === "failed") failed += 1;
    else if (requirement.verificationStatus === "pending") pending += 1;
    else notVerified += 1;
  }
  return { total: requirements.length, passed, failed, notVerified, pending, allPassed: requirements.length > 0 && passed === requirements.length };
}
