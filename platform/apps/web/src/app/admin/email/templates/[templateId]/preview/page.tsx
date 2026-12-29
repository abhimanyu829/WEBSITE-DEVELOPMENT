import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdminForEmailPage } from "@/features/email/page-auth";
import { previewEmailTemplateAdmin } from "@/features/email/service";
import { TestSendPanel } from "@/components/admin/email/EmailAdminPanels";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Preview email template" };
type Props = { params: Promise<{ templateId: string }>; searchParams: Promise<{ versionId?: string }> };

export default async function AdminEmailTemplatePreviewPage({ params, searchParams }: Props) {
  await requirePlatformAdminForEmailPage("email.analytics.view");
  const { templateId } = await params;
  const query = await searchParams;
  const preview = await previewEmailTemplateAdmin({ templateId, versionId: query.versionId ?? null });
  const accessibility = (preview.accessibility ?? {}) as Record<string, unknown>;
  return (
    <>
      <div className="admin-head"><div><h1>Template preview</h1><p>Desktop, mobile and plain-text preview of version {String(preview.version ?? "")} ({String(preview.versionStatus ?? "")}). Accessibility and deliverability checks run automatically.</p></div><Link href={`/admin/email/templates/${templateId}`} className="btn btn-ghost btn-sm">Back to editor</Link></div>
      <section className="glass-card">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          <span className="badge info">Subject: {String(preview.subject ?? "")}</span>
          <span className={`badge ${accessibility.passed ? "success" : "warn"}`}>Accessibility: {accessibility.passed ? "passed" : "needs attention"}</span>
          <span className="badge">Size: {String(accessibility.byteSize ?? 0)} bytes</span>
          <span className="badge">Preheader: {String(preview.preheader ?? "")}</span>
        </div>
        {Array.isArray(accessibility.issues) && accessibility.issues.length > 0 && <div className="alert warn" style={{ marginBottom: 12 }}>{accessibility.issues.map((issue) => <div key={String(issue)}>{String(issue)}</div>)}</div>}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 14 }}>
          <div><h3>Desktop</h3><iframe title="Desktop preview" sandbox="" srcDoc={String(preview.html ?? "")} style={{ width: "100%", height: 600, border: "1px solid var(--border)", borderRadius: 10, background: "#fff" }} /></div>
          <div><h3>Mobile (375px)</h3><iframe title="Mobile preview" sandbox="" srcDoc={String(preview.html ?? "")} style={{ width: 375, maxWidth: "100%", height: 600, border: "1px solid var(--border)", borderRadius: 10, background: "#fff" }} /></div>
          <div><h3>Plain text</h3><pre style={{ whiteSpace: "pre-wrap", fontSize: 12, maxHeight: 600, overflow: "auto" }}>{String(preview.text ?? "")}</pre>
            <h3>HTML validation</h3><pre style={{ fontSize: 12, overflow: "auto" }}>{JSON.stringify(accessibility, null, 2)}</pre>
          </div>
        </div>
        {Array.isArray(preview.headers) ? null : typeof preview.headers === "object" && preview.headers && Object.keys(preview.headers as Record<string, string>).length > 0 ? <details style={{ marginTop: 14 }}><summary>Delivery headers (List-Unsubscribe etc.)</summary><pre style={{ fontSize: 12 }}>{JSON.stringify(preview.headers, null, 2)}</pre></details> : null}
      </section>
      <div style={{ marginTop: 16 }}>
        <TestSendPanel templates={[{ templateKey: preview.templateKey, name: "Current template" }]} />
      </div>
    </>
  );
}
