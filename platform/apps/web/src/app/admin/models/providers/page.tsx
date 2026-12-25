import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { listCustomProvidersAdmin } from "@/features/custom-providers/admin";
import { CustomProvidersTable } from "@/components/admin/CustomProvidersTable";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Custom model providers" };

export default async function CustomModelProvidersPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("model.provider.manage");
  const data = await listCustomProvidersAdmin();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Model providers</h1>
          <p>Admin-managed custom model providers (OpenAI-compatible: Groq, Together AI, DeepSeek, xAI, Fireworks, Perplexity, Cerebras, Ollama, vLLM). API keys live only in .env; the panel shows presence only. Existing Phase 6 providers (OpenAI, Anthropic, Google, OpenRouter) remain untouched.</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link href="/admin/models/providers/new" className="btn btn-primary btn-sm">Add provider</Link>
          <Link href="/admin/models/providers/plan-policies" className="btn btn-ghost btn-sm">Plan policies</Link>
          <Link href="/admin/models/providers/health" className="btn btn-ghost btn-sm">Health dashboard</Link>
        </div>
      </div>
      <CustomProvidersTable providers={data.providers} envCatalog={data.envCatalog} />
    </>
  );
}
