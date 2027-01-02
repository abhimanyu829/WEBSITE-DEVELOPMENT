import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { readJson, handleApiError, securityHeaders } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireStrictAuthContext } from "@/lib/auth";
import { env } from "@/lib/env";
import { assertEditorIdentifier, requireEditorProject } from "@/features/editor-platform/access";
import {
  GATE2_HANDOFF_PATH,
  GATE2_HANDOFF_TTL_SECONDS,
  mintGate2HandoffToken,
} from "@/lib/studio/gate2-handoff";
import {
  assertGate2Eligible,
  assertGate2Quota,
  writeGate2Audit,
} from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

const SETTINGS_SECTIONS = [
  "models",
  "users",
  "account",
  "appearance",
  "channels",
  "memory",
  "subagents",
  "notification",
  "about",
] as const;

const schema = z.object({
  projectId: z.string().trim().min(1).max(160),
  settingsSection: z.enum(SETTINGS_SECTIONS).optional(),
});

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireStrictAuthContext();
    const input = await readJson(request, schema);
    const projectId = assertEditorIdentifier(input.projectId, "Project id");
    await enforceRateLimit(`gate2:launch:${auth.userId}`, 30, 60_000, "Too many Pro Editor launches. Please wait a moment.");
    await assertGate2Eligible(auth);

    const { project, workspace } = await requireEditorProject(auth, projectId);
    const owner = workspace?.owner_user_id || project.created_by || null;
    if (!owner || owner !== auth.userId) {
      throw new AppError("PROJECT_NOT_OWNED", "Project is not owned by this user.", 403);
    }
    await assertGate2Quota(auth.userId);

    // Ensure the project still has a per-user workspace record before handing off.
    const store = getStore();
    if (!workspace) {
      await store.insertRow("editor_workspaces", {
        org_id: auth.orgId,
        project_id: project.id,
        owner_user_id: auth.userId,
        template_id: project.template_id ?? null,
        template_version: project.source_template_version ?? null,
        template_snapshot_hash: project.source_template_hash ?? null,
        status: "active",
        metadata: {},
        updated_at: new Date().toISOString(),
      });
    }

    const threadId = randomUUID();
    const jti = randomUUID();
    const token = mintGate2HandoffToken({
      userId: auth.userId,
      orgId: auth.orgId,
      projectId: project.id,
      threadId,
      jti,
      ttlSeconds: GATE2_HANDOFF_TTL_SECONDS,
    });

    await writeGate2Audit({
      orgId: auth.orgId,
      userId: auth.userId,
      projectId: project.id,
      threadId,
      action: "gate2.launch.minted",
      outcome: "allow",
      ipAddress: request.headers.get("x-forwarded-for"),
      metadata: { plan: auth.plan },
    });

    const settingsParam =
      input.settingsSection && auth.isPlatformAdmin
        ? `&settings=${encodeURIComponent(input.settingsSection)}`
        : "";
    const editorUrl = `${env.gate2EditorUrl}${GATE2_HANDOFF_PATH}?t=${encodeURIComponent(token)}${settingsParam}`;
    const headers = new Headers(securityHeaders({ "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", Pragma: "no-cache" }));
    headers.set("x-request-id", request.headers.get("x-request-id") ?? randomUUID());
    return Response.json(
      {
        data: {
          editorUrl,
          projectId: project.id,
          threadId,
          expiresInSeconds: GATE2_HANDOFF_TTL_SECONDS,
        },
      },
      { status: 200, headers },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
