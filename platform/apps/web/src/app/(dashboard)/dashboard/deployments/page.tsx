import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getStore } from "@getlayers/db";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { listDeploymentHistory, listDeploymentProvidersAndPools } from "@/features/deployments/orchestrator";
import { DeploymentsPanel } from "@/components/dashboard/DeploymentsPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Deployments" };

export default async function DeploymentsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const [options, history, projects] = await Promise.all([
    listDeploymentProvidersAndPools(auth.orgId),
    listDeploymentHistory(auth.orgId),
    getStore().listProjects(auth.orgId),
  ]);

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Hosting</span>
          <h1>Deployments and rollbacks.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 660 }}>
            Deploy your projects through a routed provider pool, inspect build logs and roll back safely. Every deployment is an immutable revision; rollbacks create a new deployment rather than rewriting history.
          </p>
        </div>
      </div>

      <DeploymentsPanel
        projects={projects.map((project) => ({ id: project.id, name: project.name, slug: project.slug }))}
        deployments={history.deployments as unknown as Array<Record<string, unknown>>}
        targets={options.targets}
        providers={options.providers}
        pools={options.pools}
        revisions={history.revisions}
      />
    </>
  );
}
