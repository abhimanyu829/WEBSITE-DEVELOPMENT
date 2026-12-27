import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { CustomProviderForm } from "@/components/admin/CustomProviderForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Add custom model provider" };

export default async function NewCustomModelProviderPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("model.provider.manage");
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Add model provider</h1>
          <p>Connect any OpenAI-compatible provider with its Base URL, encrypted API key, models, and optional headers — no .env edits required.</p>
        </div>
        <Link href="/admin/models/providers" className="btn btn-ghost btn-sm">Back</Link>
      </div>
      <CustomProviderForm mode="create" />
    </>
  );
}
