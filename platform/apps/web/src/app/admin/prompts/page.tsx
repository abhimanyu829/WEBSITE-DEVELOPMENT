import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { listAdminPrompts } from "@/features/phase36/admin-services";
import { AdminPromptsRegistry } from "@/components/admin/AdminPromptsRegistry";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Prompt library" };

export default async function AdminPromptsPage() {
  await requirePlatformAdminPage();
  const auth = await requireSecurityPagePermission("security.policy.manage");
  const result = await listAdminPrompts(auth);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Prompt library</h1>
          <p>Versioned typed prompts (system, task, agent, skill, guardrail) resolved server-side only in the order guardrail → agent system → skill → task → user. Publishing runs a secret scan and tool-allowlist validation; missing plan entitlement returns <code>PROMPT_NOT_ENTITLED</code>.</p>
        </div>
      </div>
      <AdminPromptsRegistry templates={(result.templates ?? []) as Array<Record<string, unknown>>} />
    </>
  );
}
