import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { getEffectiveEntitlements } from "@/features/entitlements/engine";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Entitlements" };

export default async function FeaturesPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const entitlements = await getEffectiveEntitlements(auth.orgId, auth.userId);
  const allowed = entitlements.filter((item) => item.allowed).length;

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Entitlements</span>
          <h1>Effective features.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 660 }}>
            The live resolution of every feature for this workspace. Precedence follows the policy engine: platform kill switch, user override, workspace override, rollout, plan policy, then definition default. The admin simulator uses this exact same evaluator.
          </p>
        </div>
      </div>

      <div className="usage-grid" style={{ marginBottom: 24 }}>
        <div className="usage-card"><div className="usage-card-head"><span>Features</span><b>{entitlements.length}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Allowed</span><b>{allowed}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Blocked</span><b>{entitlements.length - allowed}</b></div></div>
        <div className="usage-card"><div className="usage-card-head"><span>Workspace</span><b style={{ fontSize: 15 }}>{auth.orgId.slice(0, 12)}...</b></div></div>
      </div>

      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 820 }}>
            <thead><tr><th>Feature</th><th>Module</th><th>Allowed</th><th>Limit</th><th>Used / remaining</th><th>Source</th><th>Required plans</th></tr></thead>
            <tbody>
              {entitlements.map((item) => (
                <tr key={item.featureKey}>
                  <td><div className="cell-main">{item.name}</div><div className="cell-sub mono">{item.featureKey}</div></td>
                  <td>{item.module} / {item.category}</td>
                  <td><span className={`badge ${item.allowed ? "success" : "danger"}`}>{item.allowed ? "Allowed" : "Blocked"}</span></td>
                  <td>{item.limit === null ? "Unlimited" : item.limit}</td>
                  <td>{item.used === null ? "-" : `${item.used} used / ${item.remaining ?? 0} left`}</td>
                  <td><span className="badge info">{item.source}</span></td>
                  <td>{item.requiredPlans.length > 0 ? item.requiredPlans.join(", ") : "-"}</td>
                </tr>
              ))}
              {entitlements.length === 0 && <tr><td colSpan={7} className="muted">No feature definitions are active.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
