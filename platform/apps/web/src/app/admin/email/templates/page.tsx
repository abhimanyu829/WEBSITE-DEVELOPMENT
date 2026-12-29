import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { listEmailTemplatesAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Email templates" };

export default async function AdminEmailTemplatesPage() {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const templates = await listEmailTemplatesAdmin();
  return (
    <>
      <div className="admin-head">
        <div><h1>Email templates</h1><p>Versioned, admin-editable premium templates. Editing creates a new version; sending uses only the approved active version.</p></div>
        <Link href="/admin/email/templates/new" className="btn btn-primary btn-sm">New template</Link>
      </div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>Template</th><th>Category</th><th>Status</th><th>Active version</th><th>Versions</th><th>Updated</th><th>Actions</th></tr></thead>
            <tbody>
              {templates.map((template) => (
                <tr key={String(template.id)}>
                  <td className="cell-main"><Link href={`/admin/email/templates/${String(template.id)}`} className="mono" style={{ fontSize: 12 }}>{String(template.templateKey)}</Link><div className="cell-sub">{String(template.name ?? "")}</div></td>
                  <td>{String(template.category ?? "")}</td>
                  <td><span className={`badge ${template.status === "active" ? "success" : template.status === "retired" ? "danger" : "warn"}`}>{String(template.status)}</span></td>
                  <td>{template.currentVersion ? `v${String(template.currentVersion)}` : "—"}</td>
                  <td>{String(template.versionsCount ?? 0)}</td>
                  <td style={{ fontSize: 11 }}>{String(template.updatedAt ?? "")}</td>
                  <td><div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}><Link className="btn btn-ghost btn-sm" href={`/admin/email/templates/${String(template.id)}`}>Edit</Link><Link className="btn btn-ghost btn-sm" href={`/admin/email/templates/${String(template.id)}/preview`}>Preview</Link><Link className="btn btn-ghost btn-sm" href={`/admin/email/templates/${String(template.id)}/versions`}>Versions</Link></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {templates.length === 0 && <p className="faint">No templates found.</p>}
      </section>
    </>
  );
}
