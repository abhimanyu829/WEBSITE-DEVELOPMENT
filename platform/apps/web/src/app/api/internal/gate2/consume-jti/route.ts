import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getStore, nowIso } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import { hashGate2OpaqueToken } from "@/lib/studio/gate2-handoff";
import {
  assertGate2Eligible,
  resolveGate2Identity,
  writeGate2Audit,
} from "@/lib/studio/gate2-service";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

const schema = z.object({
  jti: z.string().trim().min(8).max(128),
  userId: z.string().trim().min(1).max(160),
  orgId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  threadId: z.string().trim().min(1).max(160),
  expiresAt: z.union([z.number().int().positive(), z.string().datetime()]),
});

function expiresAtIso(value: number | string): string {
  if (typeof value === "number") return new Date(value * 1000).toISOString();
  return new Date(value).toISOString();
}

export async function POST(request: Request): Promise<Response> {
  return handleGate2Internal(request, schema, async (input) => {
    const store = getStore();
    const expiresAt = expiresAtIso(input.expiresAt);

    const existing = await store.getOne<Record<string, unknown>>("gate2_jti_burns", { jti: input.jti });
    if (existing) {
      await writeGate2Audit({
        orgId: input.orgId,
        userId: input.userId,
        projectId: input.projectId,
        threadId: input.threadId,
        action: "gate2.handoff.replay_denied",
        outcome: "deny",
        code: "AUTH_JTI_ALREADY_CONSUMED",
        ipAddress: request.headers.get("x-forwarded-for"),
      });
      throw new AppError("AUTH_JTI_ALREADY_CONSUMED", "Handoff token was already used.", 401);
    }
    if (Date.parse(expiresAt) <= Date.now()) {
      throw new AppError("AUTH_JWT_EXPIRED", "Handoff token has expired.", 401);
    }

    const { auth, project } = await resolveGate2Identity({
      userId: input.userId,
      orgId: input.orgId,
      projectId: input.projectId,
      threadId: input.threadId,
    });
    await assertGate2Eligible(auth);

    try {
      await store.insertRow("gate2_jti_burns", {
        jti: input.jti,
        user_id: auth.userId,
        org_id: auth.orgId,
        project_id: project.id,
        thread_id: input.threadId,
        expires_at: expiresAt,
        consumed_at: nowIso(),
        metadata: {},
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/duplicate key|unique|23505/i.test(message)) {
        throw new AppError("AUTH_JTI_ALREADY_CONSUMED", "Handoff token was already used.", 401);
      }
      throw error;
    }

    const sessionExpiresAt = new Date(Date.now() + env.gate2SessionTtlSeconds * 1000).toISOString();
    try {
      await store.insertRow("gate2_sessions", {
        id: randomUUID(),
        session_id: input.threadId,
        token_hash: hashGate2OpaqueToken(input.jti),
        user_id: auth.userId,
        org_id: auth.orgId,
        project_id: project.id,
        thread_id: input.threadId,
        created_at: nowIso(),
        last_seen_at: nowIso(),
        expires_at: sessionExpiresAt,
        revoked_at: null,
        revoked_reason: null,
        metadata: { source: "handoff" },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/duplicate key|unique|23505/i.test(message)) throw error;
    }

    await writeGate2Audit({
      orgId: auth.orgId,
      userId: auth.userId,
      projectId: project.id,
      threadId: input.threadId,
      action: "gate2.handoff.consumed",
      outcome: "allow",
      ipAddress: request.headers.get("x-forwarded-for"),
      metadata: { plan: auth.plan },
    });

    return {
      consumed: true,
      userId: auth.userId,
      orgId: auth.orgId,
      projectId: project.id,
      threadId: input.threadId,
      sessionExpiresAt,
    };
  });
}
