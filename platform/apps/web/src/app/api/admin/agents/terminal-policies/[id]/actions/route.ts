import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { duplicateTerminalProfile, rollbackTerminalProfile, updateTerminalProfile } from "@/features/security/security";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("duplicate"), newKey: z.string().trim().min(2).max(60), reason: z.string().trim().min(4).max(300) }),
  z.object({ action: z.literal("rollback"), reason: z.string().trim().min(4).max(300) }),
  z.object({ action: z.literal("set_assignments"), assignments: z.object({ plans: z.array(z.string()).max(20).optional(), users: z.array(z.string()).max(100).optional(), projects: z.array(z.string()).max(100).optional(), exceptions: z.array(z.string()).max(100).optional(), block: z.boolean().optional() }), reason: z.string().trim().min(4).max(300) }),
]);

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    void auth;
    const { id } = await ctx.params;
    const store = getStore();
    const profile = await store.getOne<Record<string, unknown>>("terminal_execution_profiles", { id });
    if (!profile) return jsonOk({ profile: null, history: [] }, 404);
    const history = await store.list<Record<string, unknown>>("configuration_change_events", { key: `terminal_profile:${String(profile.key)}` }, { orderBy: "created_at", ascending: false, limit: 50 });
    return jsonOk({ profile, history });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    if (input.action === "duplicate") return jsonOk({ profile: await duplicateTerminalProfile({ auth, id, newKey: input.newKey, reason: input.reason }) }, 201);
    if (input.action === "rollback") return jsonOk({ profile: await rollbackTerminalProfile({ auth, id, reason: input.reason }) });
    const store = getStore();
    const existing = await store.getOne<Record<string, unknown>>("terminal_execution_profiles", { id });
    if (!existing) return jsonOk({ error: "Terminal profile not found." }, 404);
    const metadata = { ...((existing.metadata as Record<string, unknown> | undefined) ?? {}), assignments: input.assignments };
    const profile = await updateTerminalProfile({ auth, id, patch: { metadata }, reason: input.reason });
    return jsonOk({ profile });
  } catch (error) {
    return handleApiError(error);
  }
}
