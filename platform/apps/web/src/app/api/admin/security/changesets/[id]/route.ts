import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { approveChangeset, getChangesetSummary, rejectChangeset } from "@/features/agent/changesets";

export const dynamic = "force-dynamic";

const schema = z.object({ decision: z.enum(["approve", "reject"]), note: z.string().trim().min(4).max(500) });
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("project.change.inspect");
    const { id } = await ctx.params;
    const store = getStore();
    const row = await store.getOne<Record<string, unknown>>("project_changesets", { id });
    if (!row) throw new AppError("NOT_FOUND", "Changeset not found.", 404);
    const summary = await getChangesetSummary(String(row.org_id), id);
    const request = await store.getOne<Record<string, unknown>>("change_approval_requests", { changeset_id: id });
    return jsonOk({ summary, request });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("project.change.inspect");
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const store = getStore();
    const row = await store.getOne<Record<string, unknown>>("project_changesets", { id });
    if (!row) throw new AppError("NOT_FOUND", "Changeset not found.", 404);
    if (input.decision === "approve") {
      const committed = await approveChangeset({ auth, changesetId: id, note: input.note });
      await store.updateRows("agent_runs", { org_id: row.org_id, id: row.agent_run_id ?? "" }, { state: "COMPLETED", execution_status: "succeeded", summary: "Changes approved by administrator and committed.", finished_at: new Date().toISOString() }).catch(() => undefined);
      return jsonOk({ summary: await getChangesetSummary(String(row.org_id), id), revisionId: committed.revisionId });
    }
    await rejectChangeset({ auth, changesetId: id, note: input.note });
    await store.updateRows("agent_runs", { org_id: row.org_id, id: row.agent_run_id ?? "" }, { state: "CANCELLED", execution_status: "cancelled", summary: "Changes rejected by administrator. Previous revision remains intact.", finished_at: new Date().toISOString() }).catch(() => undefined);
    return jsonOk({ summary: await getChangesetSummary(String(row.org_id), id) });
  } catch (error) {
    return handleApiError(error);
  }
}
