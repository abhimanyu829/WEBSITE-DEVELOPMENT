"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, Pencil, ShieldOff, ShieldCheck, TriangleAlert, Users, X } from "lucide-react";
import { PLAN_IDS, type OrganizationRow, type PlanId } from "@getlayers/shared";
import { formatDate } from "@getlayers/ui";

export interface AdminOrgItem extends OrganizationRow {
  projectCount: number;
  memberCount: number;
  deploymentCount: number;
}

export function AdminOrgs({ orgs }: { orgs: AdminOrgItem[] }) {
  const router = useRouter();
  const [items, setItems] = useState(orgs);
  const [editing, setEditing] = useState<AdminOrgItem | null>(null);
  const [plan, setPlan] = useState<PlanId>("pro");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setItems(orgs);
  }, [orgs]);

  function openPlan(org: AdminOrgItem) {
    setEditing(org);
    setPlan(org.plan);
    setReason("");
    setError(null);
  }

  async function savePlan() {
    if (!editing || busy) return;
    if (reason.trim().length < 4) return setError("Add a short reason — it is stored in the audit log.");
    setBusy("plan");
    setError(null);
    try {
      const response = await fetch(`/api/admin/orgs/${editing.id}/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan, reason: reason.trim(), expiresAt: null }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not change the plan.");
        setBusy(null);
        return;
      }
      const updated = json.data.org as OrganizationRow;
      setItems((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
      setNotice(`${updated.name} moved to the ${updated.plan === "enterprise" ? "Full Stack" : updated.plan} plan. Entitlements are active now.`);
      setEditing(null);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while changing the plan.");
      setBusy(null);
    }
  }

  async function toggleSuspend(org: AdminOrgItem) {
    const suspending = !org.suspended_at;
    const promptText = suspending ? `Suspend “${org.name}”? Members will lose access to AI edits, deploys and MCP. Reason (optional):` : `Unsuspend “${org.name}”? Reason (optional):`;
    const why = window.prompt(promptText);
    if (why === null) return;
    setBusy(`suspend:${org.id}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/orgs/${org.id}/suspend`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ suspended: suspending, reason: why || undefined }) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not update the workspace.");
        setBusy(null);
        return;
      }
      const updated = json.data.org as OrganizationRow;
      setItems((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
      setNotice(suspending ? `${updated.name} suspended.` : `${updated.name} reinstated.`);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while updating the workspace.");
      setBusy(null);
    }
  }

  return (
    <>
      {error && !editing && <div className="alert error" style={{ marginBottom: 16 }}><TriangleAlert size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {error}</div>}
      {notice && <div className="alert success" style={{ marginBottom: 16 }}><CheckCircle2 size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {notice}</div>}

      <div className="table-wrap">
        <table className="data-table" style={{ minWidth: 1000 }}>
          <thead>
            <tr>
              <th>Workspace</th>
              <th>Plan</th>
              <th>Status</th>
              <th>Projects</th>
              <th>Members</th>
              <th>Period end</th>
              <th>Source</th>
              <th style={{ textAlign: "right" }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((org) => (
              <tr key={org.id}>
                <td>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span className="float-avatar">{org.name.slice(0, 2).toUpperCase()}</span>
                    <div>
                      <div className="cell-main">{org.name}</div>
                      <div className="cell-sub mono">/{org.slug} · {org.id.slice(0, 8)}</div>
                    </div>
                  </div>
                </td>
                <td>
                  <span className={`badge ${org.plan === "free" ? "" : org.plan === "pro" ? "info" : "warn"}`}>{org.plan === "enterprise" ? "Full Stack" : org.plan}</span>
                </td>
                <td>
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    <span className={`badge ${org.plan_status === "active" ? "success" : "warn"}`}>{org.plan_status}</span>
                    {org.suspended_at && <span className="badge danger">Suspended</span>}
                  </div>
                </td>
                <td>{org.projectCount}</td>
                <td>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <Users size={13} style={{ color: "var(--faint)" }} /> {org.memberCount}
                  </span>
                </td>
                <td>{org.plan === "enterprise" ? "Lifetime" : formatDate(org.plan_current_period_end)}</td>
                <td style={{ textTransform: "capitalize" }}>{org.plan_source}</td>
                <td>
                  <div className="cell-actions" style={{ justifyContent: "flex-end" }}>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => openPlan(org)}>
                      <Pencil size={13} /> Change plan
                    </button>
                    <button type="button" className={`btn btn-sm ${org.suspended_at ? "btn-ghost" : "btn-danger"}`} onClick={() => void toggleSuspend(org)} disabled={busy === `suspend:${org.id}`}>
                      {busy === `suspend:${org.id}` ? <Loader2 size={13} className="spin" /> : org.suspended_at ? <ShieldCheck size={13} /> : <ShieldOff size={13} />}
                      {org.suspended_at ? "Unsuspend" : "Suspend"}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={8} style={{ padding: 36, textAlign: "center", color: "var(--muted)" }}>No workspaces yet. New sign-ups create a workspace automatically.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editing && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Change workspace plan" onClick={() => (busy === "plan" ? null : setEditing(null))}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h3>Change plan</h3>
                <p>Manually set the plan for {editing.name}. This writes a plan override, re-materialises entitlements immediately and records an audit entry.</p>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={() => setEditing(null)} disabled={busy === "plan"}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              {error && <div className="alert error">{error}</div>}
              <div className="field">
                <label htmlFor="org-plan">Plan</label>
                <select id="org-plan" className="select" value={plan} onChange={(event) => setPlan(event.target.value as PlanId)}>
                  {PLAN_IDS.map((id) => (
                    <option key={id} value={id}>{id === "enterprise" ? "Full Stack (enterprise)" : id === "pro" ? "Pro" : "Free"}</option>
                  ))}
                </select>
                <span className="hint">Current plan: {editing.plan} · source: {editing.plan_source}. Razorpay reconciliation will correct drift on the next cycle only for active paid subscriptions; manual grants should use a plan override reason your team recognises.</span>
              </div>
              <div className="field">
                <label htmlFor="org-reason">Reason (required, audited)</label>
                <textarea id="org-reason" className="textarea" style={{ minHeight: 84 }} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Partner account — 3 month Pro grant approved by founder" maxLength={300} />
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)} disabled={busy === "plan"}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void savePlan()} disabled={busy === "plan" || plan === editing.plan}>
                {busy === "plan" ? <Loader2 size={15} className="spin" /> : <CheckCircle2 size={15} />}
                {busy === "plan" ? "Applying…" : "Apply plan override"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
