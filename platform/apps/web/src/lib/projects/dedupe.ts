import type { ProjectRow } from "@getlayers/shared";

const STATUS_RANK: Record<string, number> = {
  deployed: 4,
  preview_ready: 3,
  draft: 2,
  failed: 1,
  archived: 0,
};

function projectTimestamp(project: ProjectRow): number {
  const raw = project.last_activity_at || project.updated_at || project.created_at || "";
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isPreferredProject(candidate: ProjectRow, current: ProjectRow): boolean {
  const candRank = STATUS_RANK[candidate.status] ?? 0;
  const currRank = STATUS_RANK[current.status] ?? 0;
  if (candRank !== currRank) return candRank > currRank;
  return projectTimestamp(candidate) >= projectTimestamp(current);
}

/**
 * Collapses duplicate remixes of the same template into one canonical entry
 * (highest status, then most recent activity). Non-template blank projects
 * stay individual. Archived rows are never preferred over active rows.
 */
export function deduplicateTemplateProjects(projects: ProjectRow[]): ProjectRow[] {
  const chosenByTemplate = new Map<string, ProjectRow>();
  const result: ProjectRow[] = [];

  for (const project of projects) {
    if (!project.template_id) continue;
    const existing = chosenByTemplate.get(project.template_id);
    if (!existing || isPreferredProject(project, existing)) {
      chosenByTemplate.set(project.template_id, project);
    }
  }

  const emittedTemplates = new Set<string>();
  for (const project of projects) {
    if (!project.template_id) {
      result.push(project);
      continue;
    }
    if (emittedTemplates.has(project.template_id)) continue;
    const canonical = chosenByTemplate.get(project.template_id);
    if (canonical) {
      result.push(canonical);
      emittedTemplates.add(project.template_id);
    }
  }

  return result;
}

