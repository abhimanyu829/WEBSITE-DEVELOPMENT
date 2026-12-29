import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { getEmailTemplateAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email template versions" };
type Props = { params: Promise<{ templateId: string }> };

export default async function AdminEmailTemplateVersionsPage({ params }: Props) {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const { templateId } = await params;
  const data = await getEmailTemplateAdmin(templateId);
  const template = data.template as Record<string, unknown>;
  const versions = (data.versions as Array<Record<string, unknown>>) ?? [];
  return (
    <>
      <div className="admin-head"><div><h1>Version history</h1><p>Template <span className="mono">{String(template.template_key)}</span> — versioned edits, approvals and retirement history.</p></div><Link href={`/admin/email/templates/${templateId}`} className="btn btn-ghost btn-sm">Back to editor</Link></div>
      <section className="glass-card">
        <div className="table-wrap"><table className="data-table" style={{ minWidth: 880 }}><thead><tr><th>Version</th><th>Status</th><th>Subject</th><th>Change note</th><th>Approved</th><th>Created</th><th>Actions</th></tr></thead><tbody>
          {versions.map((version) => (
            <tr key={String(version.id)}>
              <td className="cell-main">v{String(version.version)} {version.id === template.current_version_id ? <span className="badge success">current</span> : null}</td>
              <td><span className={`badge ${version.status === "active" ? "success" : version.status === "retired" ? "danger" : "warn"}`}>{String(version.status)}</span></td>
              <td>{String(version.subject_line ?? "")}</td>
              <td className="faint" style={{ fontSize: 12 }}>{String(version.change_note ?? "—")}</td>
              <td style={{ fontSize: 11 }}>{String(version.approved_at ?? "—")}</td>
              <td style={{ fontSize: 11 }}>{String(version.created_at ?? "—")}</td>
              <td><Link className="btn btn-ghost btn-sm" href={`/admin/email/templates/${templateId}/preview?versionId=${String(version.id)}`}>Preview</Link></td>
            </tr>
          ))}
        </tbody></table></div>
        {versions.length === 0 && <p className="faint">No versions yet.</p>}
      </section>
    </>
  );
}
