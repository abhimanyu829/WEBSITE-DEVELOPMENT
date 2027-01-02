import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { normalizeDomain } from "@getlayers/domains";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import {
  assertGate2Eligible,
  resolveGate2Identity,
  writeGate2Audit,
} from "@/lib/studio/gate2-service";
import {
  checkManagedDomainDns,
  connectManagedDomain,
  listManagedDomains,
  verifyManagedDomain,
} from "@/features/domains/domains";

export const dynamic = "force-dynamic";

const schema = z.object({
  userId: z.string().trim().min(1).max(160),
  orgId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  threadId: z.string().trim().min(1).max(160),
  action: z.enum(["list", "connect", "verify", "check-dns"]).default("list"),
  domain: z.string().trim().min(4).max(253).optional(),
  customDomainId: z.string().trim().min(1).max(160).optional(),
});

export async function POST(request: Request): Promise<Response> {
  return handleGate2Internal(request, schema, async (input) => {
    const { auth, project } = await resolveGate2Identity(input);
    await assertGate2Eligible(auth);

    if (input.action === "list") {
      const all = await listManagedDomains(auth.orgId);
      const domains = all.filter((item) => item.projectId === project.id);
      return { projectId: project.id, domains };
    }

    if (input.action === "connect") {
      if (!input.domain) throw new AppError("VALIDATION_ERROR", "Domain is required.", 400);
      const normalized = normalizeDomain(input.domain);
      const existingAll = await listManagedDomains(auth.orgId);
      const existing = existingAll.find(
        (item) => item.projectId === project.id && normalizeDomain(item.domain) === normalized,
      );
      const domain = existing ?? await connectManagedDomain({
        auth,
        projectId: project.id,
        domain: normalized,
      });
      await writeGate2Audit({
        orgId: auth.orgId,
        userId: auth.userId,
        projectId: project.id,
        threadId: input.threadId,
        action: existing ? "gate2.domain.reused" : "gate2.domain.connected",
        outcome: "allow",
        ipAddress: request.headers.get("x-forwarded-for"),
        metadata: { domain: domain.domain, customDomainId: domain.id },
      });
      return { projectId: project.id, domain, reused: Boolean(existing) };
    }

    if (!input.customDomainId) {
      throw new AppError("VALIDATION_ERROR", "customDomainId is required.", 400);
    }
    const existingAll = await listManagedDomains(auth.orgId);
    const owned = existingAll.find(
      (item) => item.id === input.customDomainId && item.projectId === project.id,
    );
    if (!owned) {
      throw new AppError("NOT_FOUND", "Domain not found for this project.", 404);
    }

    const domain = input.action === "verify"
      ? await verifyManagedDomain({ auth, customDomainId: owned.id })
      : await checkManagedDomainDns({ auth, customDomainId: owned.id });

    await writeGate2Audit({
      orgId: auth.orgId,
      userId: auth.userId,
      projectId: project.id,
      threadId: input.threadId,
      action: input.action === "verify" ? "gate2.domain.verified" : "gate2.domain.dns_checked",
      outcome: "allow",
      ipAddress: request.headers.get("x-forwarded-for"),
      metadata: {
        domain: domain.domain,
        customDomainId: domain.id,
        verificationStatus: domain.verificationStatus,
        dnsStatus: domain.dnsStatus,
      },
    });
    return { projectId: project.id, domain };
  });
}
