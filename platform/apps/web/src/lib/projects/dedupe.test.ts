import { describe, expect, it } from "vitest";
import type { ProjectRow } from "@getlayers/shared";
import { deduplicateTemplateProjects } from "./dedupe";

function makeProject(overrides: Partial<ProjectRow> & { id: string }): ProjectRow {
  return {
    org_id: "org-1",
    template_id: "tpl-slotted",
    name: "Slotted Remix",
    slug: overrides.id,
    description: "",
    status: "draft",
    preview_url: null,
    deployed_url: null,
    current_deployment_id: null,
    sandbox_id: null,
    created_by: "user-1",
    last_activity_at: "2027-01-01T00:00:00.000Z",
    created_at: "2027-01-01T00:00:00.000Z",
    updated_at: "2027-01-01T00:00:00.000Z",
    archived_at: null,
    ...overrides,
  } as ProjectRow;
}

describe("deduplicateTemplateProjects", () => {
  it("collapses multiple remixes of the same template into one preferring higher status", () => {
    const projects = [
      makeProject({ id: "p1", status: "draft", last_activity_at: "2027-01-02T12:00:00.000Z" }),
      makeProject({ id: "p2", status: "preview_ready", last_activity_at: "2027-01-01T12:00:00.000Z" }),
      makeProject({ id: "p3", status: "preview_ready", last_activity_at: "2027-01-02T10:00:00.000Z" }),
    ];
    const result = deduplicateTemplateProjects(projects);
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe("p3");
  });

  it("keeps distinct templates and blank projects separate", () => {
    const projects = [
      makeProject({ id: "p1", template_id: "tpl-a", status: "draft" }),
      makeProject({ id: "p2", template_id: "tpl-b", status: "preview_ready" }),
      makeProject({ id: "p3", template_id: null, status: "draft" }),
      makeProject({ id: "p4", template_id: null, status: "draft" }),
    ];
    const result = deduplicateTemplateProjects(projects);
    expect(result.map((p) => p.id)).toEqual(["p1", "p2", "p3", "p4"]);
  });

  it("prefers deployed over preview_ready and draft", () => {
    const projects = [
      makeProject({ id: "p1", status: "draft", last_activity_at: "2027-01-03T00:00:00.000Z" }),
      makeProject({ id: "p2", status: "deployed", last_activity_at: "2027-01-01T00:00:00.000Z" }),
      makeProject({ id: "p3", status: "preview_ready", last_activity_at: "2027-01-02T00:00:00.000Z" }),
    ];
    const result = deduplicateTemplateProjects(projects);
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe("p2");
  });
});

