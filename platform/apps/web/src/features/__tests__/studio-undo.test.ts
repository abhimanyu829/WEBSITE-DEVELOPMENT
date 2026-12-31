import { it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuthContext } from "@getlayers/shared";

it("undo middle edit preserves later edits, rejects repeat and conflicting undo", async () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-undo-"));
  try {
    vi.stubEnv("LOCAL_DATA_FILE", join(dir, "test.json"));
    vi.stubEnv("ALLOW_DEMO_MODE", "true");
    for (const key of ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "STUDIO_ENGINE_URL"]) vi.stubEnv(key, undefined);
    const { getStore } = await import("@getlayers/db");
    const { captureEdit, undoEdit, reverseEdit } = await import("@/features/editor-platform/checkpoints");
    const db = getStore(), orgId = "undo-org", projectId = "undo-project", userId = "undo-user";
    const auth = { orgId, userId, role: "owner", plan: "pro" } as AuthContext;
    await db.insertRow("organizations", { id: orgId, name: "Undo", slug: orgId, plan: "pro", plan_status: "active", suspended_at: null });
    await db.insertRow("projects", { id: projectId, org_id: orgId, slug: projectId, name: "Undo", status: "draft", created_by: userId, archived_at: null });
    await db.insertRow("project_files", { project_id: projectId, path: "index.html", content: "A B C", version: 1, updated_by: userId });
    async function edit(content: string) {
      const pre = await captureEdit(auth, projectId, content);
      await db.applyFileOperations({ orgId, projectId, userId, promptMessageId: null, createdByAi: true, operations: [{ op: "update_file", path: "index.html", content, summary: "edit" }] });
      return captureEdit(auth, projectId, content, pre.id);
    }
    await edit("First B C");
    const middle = await edit("First Second C");
    await edit("First Second Third");
    await expect(undoEdit({ ...auth, userId: "other" }, projectId, middle.id)).rejects.toThrow();
    await undoEdit(auth, projectId, middle.id);
    expect((await db.getProjectFiles(projectId))[0]?.content).toBe("First B Third");
    await expect(undoEdit(auth, projectId, middle.id)).rejects.toThrow(/already undone/i);
    expect(reverseEdit("red", "blue", "green")).toBeNull();
    expect(reverseEdit("red", "blue", "blueish")).toBeNull();
  } finally { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); }
});