import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { AdminSkillsPanel } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Skill review" };

export default async function AdminSkillDetailPage({ params }: { params: Promise<{ skillId: string }> }) {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.policy.manage");
  const { skillId } = await params;
  const skill = await getStore().getOne<Record<string, unknown>>("agent_skills", { id: skillId });
  if (!skill) return <div className="alert error">Skill not found.</div>;
  const manifest = (skill.manifest ?? {}) as Record<string, unknown>;
  const pending = skill.status === "pending" ? [skill] : [];
  const listView = [{
    id: skill.id,
    key: skill.key,
    name: skill.name,
    version: skill.version,
    status: skill.status,
    tier: skill.tier,
    permissions: manifest.permissions ?? [],
    dependencies: manifest.dependencies ?? [],
    manifestHash: skill.manifest_hash,
    active: skill.active,
  }];
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="admin-head"><div><h1>Skill review: {String(skill.name)}</h1><p><Link href="/admin/agents/skills" style={{ textDecoration: "underline" }}>Back to skills</Link> · key <code className="mono">{String(skill.key)}</code> · version {String(skill.version)}</p></div></div>
      <section className="glass-card">
        <h3>Manifest summary</h3>
        <dl className="kv">
          <dt>Status</dt><dd>{String(skill.status)}</dd>
          <dt>Tier</dt><dd>{String(skill.tier ?? "built_in")}</dd>
          <dt>Description</dt><dd>{String(skill.description ?? "-")}</dd>
          <dt>Permissions</dt><dd className="mono">{Array.isArray(manifest.permissions) ? (manifest.permissions as unknown[]).join(", ") : "-"}</dd>
          <dt>Dependencies</dt><dd className="mono">{Array.isArray(manifest.dependencies) ? (manifest.dependencies as unknown[]).join(", ") || "none" : "none"}</dd>
          <dt>Manifest hash</dt><dd className="mono" style={{ overflowWrap: "anywhere" }}>{String(skill.manifest_hash)}</dd>
        </dl>
        <h4 style={{ marginTop: 14 }}>Instructions (treated as untrusted content at runtime)</h4>
        <pre className="code-block" style={{ whiteSpace: "pre-wrap", padding: 12, fontSize: 11.5, maxHeight: 260, overflow: "auto" }}>{String(manifest.instructions ?? "")}</pre>
      </section>
      <AdminSkillsPanel skills={listView} pending={pending} canManage />
    </div>
  );
}
