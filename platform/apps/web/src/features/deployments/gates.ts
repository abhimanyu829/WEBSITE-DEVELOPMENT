import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";

/**
 * Fail-closed deployment environment gates shared by the legacy deploy service,
 * the Phase 20 orchestrator and rollback paths:
 *  - global maintenance_mode feature flag
 *  - legacy deployments feature flag
 *  - real active maintenance windows (system_maintenance_windows time range)
 *  - active admin deployment suspensions for the workspace
 */
export async function assertDeploymentGates(orgId: string): Promise<void> {
  const store = getStore();
  if (await store.isFeatureEnabled("maintenance_mode", false)) {
    throw new AppError("FORBIDDEN", "Deployments are paused for scheduled maintenance.", 503);
  }
  if (!(await store.isFeatureEnabled("deployments", true))) {
    throw new AppError("FORBIDDEN", "Deployments are temporarily disabled by the platform admin.", 503);
  }
  const windows = await store.list<Record<string, unknown>>("system_maintenance_windows", { status: "scheduled" }, { limit: 100 });
  const now = Date.now();
  const activeWindow = windows.find((row) => {
    const starts = Date.parse(String(row.starts_at ?? ""));
    const ends = Date.parse(String(row.ends_at ?? ""));
    return Number.isFinite(starts) && Number.isFinite(ends) && starts <= now && now <= ends;
  });
  if (activeWindow) {
    throw new AppError("FORBIDDEN", "Deployments are paused during an active maintenance window.", 503);
  }
  const suspensions = await store.list<Record<string, unknown>>("deployment_suspensions", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 50 });
  if (suspensions.some((row) => !row.lifted_at)) {
    throw new AppError("FORBIDDEN", "Deployments for this workspace are suspended by a platform admin. Contact support.", 403);
  }
}
