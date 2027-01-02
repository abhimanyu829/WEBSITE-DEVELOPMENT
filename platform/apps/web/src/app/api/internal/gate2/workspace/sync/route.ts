import { z } from "zod";
import { getStore } from "@getlayers/db";
import { AppError, validateProjectPath, type AiOperation } from "@getlayers/shared";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import {
  GATE2_MAX_FILE_BYTES,
  GATE2_MAX_SYNC_FILES,
  isGate2SensitivePath,
  validateGate2SyncFiles,
} from "@/lib/studio/gate2-handoff";
import {
  assertGate2Eligible,
  resolveGate2Identity,
  writeGate2Audit,
} from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

const fileSchema = z.object({
  path: z.string().min(1).max(240),
  content: z.string().max(GATE2_MAX_FILE_BYTES),
});

const schema = z.object({
  userId: z.string().trim().min(1).max(160),
  orgId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  threadId: z.string().trim().min(1).max(160),
  files: z.array(fileSchema).max(GATE2_MAX_SYNC_FILES).default([]),
  deletions: z.array(z.string().min(1).max(240)).max(GATE2_MAX_SYNC_FILES).default([]),
});

export async function POST(request: Request): Promise<Response> {
  return handleGate2Internal(request, schema, async (input) => {
    const { auth, project } = await resolveGate2Identity(input);
    await assertGate2Eligible(auth);

    let files: Array<{ path: string; content: string }>;
    try {
      files = validateGate2SyncFiles(input.files);
    } catch (error) {
      await writeGate2Audit({
        orgId: input.orgId,
        userId: input.userId,
        projectId: input.projectId,
        threadId: input.threadId,
        action: "gate2.workspace.sync_denied",
        outcome: "deny",
        code: "PATH_DENIED",
        ipAddress: request.headers.get("x-forwarded-for"),
      });
      throw error;
    }

    const deletions: string[] = [];
    const seenDeletions = new Set<string>();
    for (const rawPath of input.deletions) {
      let path: string;
      try {
        path = validateProjectPath(rawPath);
      } catch {
        throw new AppError("VALIDATION_ERROR", "Invalid deletion path.", 400, { code: "PATH_DENIED" });
      }
      if (isGate2SensitivePath(path)) {
        throw new AppError("VALIDATION_ERROR", "Deletion path is not allowed.", 400, { code: "PATH_DENIED" });
      }
      if (!seenDeletions.has(path)) {
        seenDeletions.add(path);
        deletions.push(path);
      }
    }

    const store = getStore();
    const current = await store.getProjectFiles(project.id);
    const byPath = new Map(current.map((file) => [file.path, file]));
    const operations: AiOperation[] = [];
    const syncPaths = new Set<string>();

    for (const file of files) {
      syncPaths.add(file.path);
      const existing = byPath.get(file.path);
      if (existing && existing.content === file.content) continue;
      operations.push(
        existing
          ? { op: "update_file", path: file.path, content: file.content, summary: "Pro Editor workspace sync" }
          : { op: "create_file", path: file.path, content: file.content, summary: "Pro Editor workspace sync" },
      );
    }
    for (const path of deletions) {
      if (syncPaths.has(path)) continue;
      if (!byPath.has(path)) continue;
      operations.push({ op: "delete_file", path, summary: "Pro Editor workspace delete" });
    }

    try {
      if (operations.length > 0) {
        await store.applyFileOperations({
          orgId: auth.orgId,
          projectId: project.id,
          userId: auth.userId,
          promptMessageId: null,
          createdByAi: false,
          operations,
        });
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("WORKSPACE_SYNC_FAILED", "Workspace changes could not be written.", 502);
    }

    await writeGate2Audit({
      orgId: auth.orgId,
      userId: auth.userId,
      projectId: project.id,
      threadId: input.threadId,
      action: "gate2.workspace.synced",
      outcome: "allow",
      ipAddress: request.headers.get("x-forwarded-for"),
      metadata: { applied: operations.length, files: files.length, deletions: deletions.length },
    });

    return {
      applied: operations.map((operation) => ({ path: operation.path, op: operation.op })),
      appliedCount: operations.length,
      syncedAt: new Date().toISOString(),
    };
  });
}
