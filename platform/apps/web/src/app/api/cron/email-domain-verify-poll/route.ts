import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getStore } from "@getlayers/db";
import { verifySenderDomain } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    authorizeCron(request);
    const store = getStore();
    const domains = await store.list<Record<string, unknown>>("email_sender_domains", {}, { limit: 200 });
    const pending = domains.filter((domain) => ["pending", "dkim_verified", "spf_verified", "dmarc_verified", "failed"].includes(String(domain.verification_status)));
    const results = [];
    for (const domain of pending) {
      try {
        const updated = await verifySenderDomain({ domainId: String(domain.id), store });
        results.push({ domainId: String(domain.id), domain: String(domain.domain), status: String(updated.verificationStatus) });
      } catch {
        results.push({ domainId: String(domain.id), domain: String(domain.domain), status: "error" });
      }
    }
    return jsonOk({ job: "email-domain-verify-poll", checked: results.length, results });
  } catch (error) {
    return handleApiError(error);
  }
}
