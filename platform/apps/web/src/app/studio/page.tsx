import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { requireStudioAuth, featureAllowedForAuth } from "@/features/studio/guard";
import { forbidden } from "next/navigation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio" };

export default async function StudioHomePage() {
  const auth = await requireStudioAuth("/studio");
  if (!(await featureAllowedForAuth(auth, "studio.editor.access"))) forbidden();
  const projects = await getStore().listProjects(auth.orgId);

  return (
    <main style={{ maxWidth: 1180, margin: "0 auto", padding: "40px 24px", display: "grid", gap: 24 }}>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Studio</span>
          <h1>Full-stack AI workspace.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 680 }}>Open a project in the isolated Studio workspace. The agent plans, edits in validated changesets and executes only authorized tools. Source files and terminal output are never returned to you.</p>
        </div>
        <Link href="/templates" className="btn btn-primary">Start from a template</Link>
      </div>
      {projects.length === 0 ? (
        <div className="empty-state">
          <h3>No projects yet</h3>
          <p>Pick a template to fork a project, then open it in Studio.</p>
          <Link href="/templates" className="btn btn-primary">Browse templates</Link>
        </div>
      ) : (
        <div className="three-col">
          {projects.map((project) => (
            <div key={project.id} className="glass-card" style={{ display: "grid", gap: 8 }}>
              <span className={`badge ${project.status === "deployed" ? "success" : "info"}`}>{project.status}</span>
              <h3 style={{ margin: 0 }}>{project.name}</h3>
              <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>{project.description}</p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                <Link href={`/studio/editor/${project.id}`} className="btn btn-primary btn-sm">Open Studio</Link>
                <Link href={`/studio/${project.id}`} className="btn btn-ghost btn-sm">Classic editor</Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
