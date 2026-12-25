import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { getCustomProviderAdmin } from "@/features/custom-providers/admin";
import { CustomProviderModels } from "@/components/admin/CustomProviderModels";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ providerKey: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { providerKey } = await params;
  return { title: `Admin - ${providerKey} models` };
}

export default async function CustomModelProviderModelsPage({ params }: Props) {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("model.provider.manage");
  const { providerKey } = await params;
  const data = await getCustomProviderAdmin(providerKey).catch(() => null);
  if (!data) notFound();
  const defaultModelId = typeof (data.provider.defaultModelId ?? data.provider.default_model_id) === "string" ? String(data.provider.defaultModelId ?? data.provider.default_model_id) : null;
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Models · {providerKey}</h1>
          <p>Fetch the model list from the provider&apos;s /models endpoint and choose which models to expose to Studio.</p>
        </div>
        <Link href={`/admin/models/providers/${encodeURIComponent(providerKey)}`} className="btn btn-ghost btn-sm">Back to provider</Link>
      </div>
      <CustomProviderModels providerKey={providerKey} initialModels={data.models} defaultModelId={defaultModelId} />
    </>
  );
}
