import { z } from "zod";
import { getStore } from "@getlayers/db";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import { sanitizeGate2ExportFiles } from "@/lib/studio/gate2-handoff";
import {
  assertGate2Eligible,
  resolveGate2Identity,
  toGate2ProjectPayload,
} from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  userId: z.string().trim().min(1).max(160),
  orgId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  threadId: z.string().trim().min(1).max(160),
});

export async function POST(request: Request): Promise<Response> {
  return handleGate2Internal(request, schema, async (input) => {
    const { auth, project } = await resolveGate2Identity(input);
    await assertGate2Eligible(auth);
    const store = getStore();
    const rows = await store.getProjectFiles(project.id);
    // Only project_files owned by the caller's project are exported. Template
    // tables and any binary/credential artifacts are never read or exposed.
    const files = sanitizeGate2ExportFiles(
      rows
        .filter((row) => !row.binary_key)
        .map((row) => ({ path: row.path, content: row.content, version: row.version })),
    );
    return {
      project: toGate2ProjectPayload(project),
      files,
      exportedAt: new Date().toISOString(),
    };
  });
}
