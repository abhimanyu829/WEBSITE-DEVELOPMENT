import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { notifyGate2ConfigInvalidate } from "@/lib/studio/gate2-service";
import {
  deleteFeatureOverride,
  listEffectiveEntitlementsForOrg,
  listFeatureControls,
  revokeFeatureForUser,
  setFeatureOverride,
  setFeatureRollout,
  simulatePolicyForAdmin,
  snapshotFeaturePolicy,
  updateFeatureDefinition,
} from "@/features/admin/control";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_definition"),
    featureKey: z.string().trim().min(1).max(80),
    defaultEnabled: z.boolean().optional(),
    active: z.boolean().optional(),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("set_override"),
    scope: z.enum(["workspace", "user"]),
    orgId: z.string().trim().min(1).max(120),
    userId: z.string().trim().max(120).nullable().optional(),
    featureKey: z.string().trim().min(1).max(80),
    enabled: z.boolean(),
    limitValue: z.number().int().min(0).max(1_000_000).nullable().optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("delete_override"),
    scope: z.enum(["workspace", "user"]),
    overrideId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("revoke"),
    orgId: z.string().trim().min(1).max(120),
    userId: z.string().trim().min(1).max(120),
    featureKey: z.string().trim().min(1).max(80),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("set_rollout"),
    featureKey: z.string().trim().min(1).max(80),
    status: z.enum(["enabled", "disabled", "kill_switch"]),
    rolloutPct: z.number().int().min(0).max(100).optional(),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("snapshot"),
    featureKey: z.string().trim().min(1).max(80),
    note: z.string().trim().max(500),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("simulate"),
    orgId: z.string().trim().min(1).max(120),
    userId: z.string().trim().max(120).nullable().optional(),
    featureKey: z.string().trim().min(1).max(80),
    operation: z.string().trim().max(60).optional(),
    simulatedOverrides: z
      .object({
        platformDisabled: z.boolean().optional(),
        userEnabled: z.boolean().optional(),
        userLimit: z.number().int().min(0).max(1_000_000).nullable().optional(),
        workspaceEnabled: z.boolean().optional(),
        workspaceLimit: z.number().int().min(0).max(1_000_000).nullable().optional(),
        planEnabled: z.boolean().optional(),
        planLimit: z.number().int().min(0).max(1_000_000).nullable().optional(),
        assetEnabled: z.boolean().nullable().optional(),
      })
      .optional(),
  }),
]);

export async function GET(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const url = new URL(request.url);
    const orgId = url.searchParams.get("orgId");
    const userId = url.searchParams.get("userId");
    const controls = await listFeatureControls();
    const effectiveEntitlements = orgId ? await listEffectiveEntitlementsForOrg(orgId, userId) : [];
    return jsonOk({ ...controls, effectiveEntitlements });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    if (input.action === "simulate") {
      const so = input.simulatedOverrides;
      const simulatedOverrides = so
        ? {
            ...(so.platformDisabled !== undefined ? { platformDisabled: so.platformDisabled } : {}),
            ...(so.userEnabled !== undefined ? { userEnabled: so.userEnabled } : {}),
            ...(so.userLimit !== undefined ? { userLimit: so.userLimit } : {}),
            ...(so.workspaceEnabled !== undefined ? { workspaceEnabled: so.workspaceEnabled } : {}),
            ...(so.workspaceLimit !== undefined ? { workspaceLimit: so.workspaceLimit } : {}),
            ...(so.planEnabled !== undefined ? { planEnabled: so.planEnabled } : {}),
            ...(so.planLimit !== undefined ? { planLimit: so.planLimit } : {}),
            ...(so.assetEnabled !== undefined ? { assetEnabled: so.assetEnabled } : {}),
          }
        : null;
      const result = await simulatePolicyForAdmin({
        orgId: input.orgId,
        userId: input.userId ?? null,
        featureKey: input.featureKey,
        ...(input.operation !== undefined ? { operation: input.operation } : {}),
        ...(simulatedOverrides ? { simulatedOverrides } : {}),
      });
      return jsonOk({ result });
    }
    if (input.action === "set_override") {
      const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
      const override = await setFeatureOverride({
        actorUserId: auth.userId,
        scope: input.scope,
        orgId: input.orgId,
        userId: input.userId ?? null,
        featureKey: input.featureKey,
        enabled: input.enabled,
        limitValue: input.limitValue ?? null,
        expiresAt: input.expiresAt ?? null,
        reason: input.reason,
      });
      notifyGate2ConfigInvalidate("feature.override");
      return jsonOk({ override }, 201);
    }
    if (input.action === "update_definition") {
      const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
      const definition = await updateFeatureDefinition({
        actorUserId: auth.userId,
        featureKey: input.featureKey,
        ...(input.defaultEnabled !== undefined ? { defaultEnabled: input.defaultEnabled } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        reason: input.reason,
      });
      notifyGate2ConfigInvalidate("feature.definition");
      return jsonOk({ definition });
    }
    if (input.action === "snapshot") {
      const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
      const snapshot = await snapshotFeaturePolicy({ actorUserId: auth.userId, featureKey: input.featureKey, note: input.note, reason: input.reason });
      notifyGate2ConfigInvalidate("feature.snapshot");
      return jsonOk({ snapshot }, 201);
    }
    if (input.action === "set_rollout") {
      const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
      if (input.status === "kill_switch") {
        await requireElevatedAdmin();
      }
      const rollout = await setFeatureRollout({
        actorUserId: auth.userId,
        featureKey: input.featureKey,
        status: input.status,
        ...(input.rolloutPct !== undefined ? { rolloutPct: input.rolloutPct } : {}),
        reason: input.reason,
      });
      notifyGate2ConfigInvalidate("feature.rollout");
      return jsonOk({ rollout });
    }
    // Destructive actions: delete override and revoke feature require elevated permission.
    const elevated = await requireElevatedAdmin();
    if (input.action === "delete_override") {
      await deleteFeatureOverride({ actorUserId: elevated.userId, scope: input.scope, overrideId: input.overrideId, reason: input.reason });
      notifyGate2ConfigInvalidate("feature.override_deleted");
      return jsonOk({ deleted: true });
    }
    const revocation = await revokeFeatureForUser({
      actorUserId: elevated.userId,
      orgId: input.orgId,
      userId: input.userId,
      featureKey: input.featureKey,
      reason: input.reason,
    });
    notifyGate2ConfigInvalidate("feature.revoked");
    return jsonOk({ revocation }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
