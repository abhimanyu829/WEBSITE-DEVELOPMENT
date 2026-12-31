import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import {
  approveAdminSkillVersion,
  createAdminSkillDraft,
  listAdminSkillsRegistry,
  pinStudioSkill,
  rejectAdminSkillVersion,
  submitAdminSkillForReview,
  updateAdminSkillDraft,
} from "@/features/phase36/admin-services";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    key: z.string().trim().min(2).max(80),
    name: z.string().trim().min(2).max(160),
    description: z.string().trim().max(1000).optional(),
    instructions: z.string().trim().min(10).max(12000),
    toolAllowlist: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
    agentKeys: z.array(z.string().trim().min(1).max(50)).min(1).max(14),
    dependencies: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    tier: z.enum(["standard", "premium"]).optional(),
    requiredFeatureKey: z.string().trim().min(1).max(120).nullable().optional(),
    reason: z.string().trim().min(4).max(400).optional(),
  }),
  z.object({
    action: z.literal("update"),
    skillKey: z.string().trim().min(2).max(80),
    versionId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(400),
    name: z.string().trim().min(2).max(160).optional(),
    description: z.string().trim().max(1000).optional(),
    instructions: z.string().trim().min(10).max(12000).optional(),
    toolAllowlist: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    agentKeys: z.array(z.string().trim().min(1).max(50)).min(1).max(14).optional(),
    dependencies: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    tier: z.enum(["standard", "premium"]).optional(),
    requiredFeatureKey: z.string().trim().min(1).max(120).nullable().optional(),
  }),
  z.object({
    action: z.literal("submit"),
    skillKey: z.string().trim().min(2).max(80),
    versionId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(400).optional(),
  }),
  z.object({
    action: z.literal("approve"),
    skillKey: z.string().trim().min(2).max(80),
    versionId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(400),
  }),
  z.object({
    action: z.literal("reject"),
    skillKey: z.string().trim().min(2).max(80),
    versionId: z.string().trim().min(1).max(120),
    note: z.string().trim().min(4).max(400).optional(),
    reason: z.string().trim().min(4).max(400).optional(),
  }),
  z.object({
    action: z.literal("pin"),
    sessionId: z.string().trim().min(1).max(120),
    skillKey: z.string().trim().min(2).max(80),
    versionId: z.string().trim().min(1).max(120).nullable().optional(),
  }),
]);

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const result = await listAdminSkillsRegistry(auth);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    if (input.action === "create") {
      const version = await createAdminSkillDraft(auth, input as Parameters<typeof createAdminSkillDraft>[1]);
      return jsonOk({ version, skill: version }, 201);
    }
    if (input.action === "update") {
      const version = await updateAdminSkillDraft(auth, input as Parameters<typeof updateAdminSkillDraft>[1]);
      return jsonOk({ version });
    }
    if (input.action === "submit") {
      const version = await submitAdminSkillForReview(auth, input as Parameters<typeof submitAdminSkillForReview>[1]);
      return jsonOk({ version });
    }
    if (input.action === "approve") {
      const version = await approveAdminSkillVersion(auth, input as Parameters<typeof approveAdminSkillVersion>[1]);
      return jsonOk({ version });
    }
    if (input.action === "reject") {
      const note = input.note ?? input.reason;
      if (!note) throw new AppError("VALIDATION_ERROR", "A rejection reason is required.", 400);
      const version = await rejectAdminSkillVersion(auth, { skillKey: input.skillKey, versionId: input.versionId, note });
      return jsonOk({ version });
    }
    const pin = await pinStudioSkill(auth, { sessionId: input.sessionId, skillKey: input.skillKey, versionId: input.versionId ?? null });
    return jsonOk({ pin });
  } catch (error) {
    return handleApiError(error);
  }
}
