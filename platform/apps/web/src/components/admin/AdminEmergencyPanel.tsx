"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, ShieldAlert } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

const CONTROLS: Array<{ key: string; label: string }> = [
  { key: "agent_execution", label: "Disable AI agent execution" },
  { key: "terminal", label: "Disable agent terminal" },
  { key: "model_provider", label: "Disable external model providers" },
  { key: "connector", label: "Disable connector execution" },
  { key: "mcp", label: "Disable MCP capabilities" },
  { key: "egress", label: "Disable external network egress" },
  { key: "new_editor_sessions", label: "Disable new editor sessions" },
  { key: "project_suspension", label: "Suspend project operations" },
];

export function AdminEmergencyPanel({ initialControls, suspendedAccounts = [], workspaceStates = [] }: { initialControls: Record<string, boolean>; suspendedAccounts?: Array<Record<string, unknown>>; workspaceStates?: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const [controls, setControls] = useState(initialControls);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function toggle(key: string, disabled: boolean) {
    const reason = window.prompt(`${disabled ? "Disable" : "Enable"} ${key.replace(/_/g, " ")}. Reason (audited, elevated permission required)`);
    if (!reason || reason.trim().length < 4) return;
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ controls: Record<string, boolean> }>("/api/admin/security/global-controls", { method: "POST", body: { action: "set", key, disabled, reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not update the global control.");
    else {
      if (result.data?.controls) setControls(result.data.controls);
      setNotice(`${key.replace(/_/g, " ")} is now ${disabled ? "disabled" : "enabled"}.`);
      router.refresh();
    }
    setBusy(null);
  }

  async function restoreWorkspace(orgId: string) {
    const reason = window.prompt("Reason to restore this quarantined workspace (audited)");
    if (!reason || reason.trim().length < 4) return;
    setBusy(`ws:${orgId}`);
    const result = await apiRequest("/api/admin/security/global-controls", { method: "POST", body: { action: "restore_workspace", orgId, reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not restore workspace.");
    else setNotice("Workspace restored.");
    setBusy(null);
    router.refresh();
  }

  async function resumeAccount(userId: string, orgId: string) {
    const reason = window.prompt("Reason to resume this account (audited)");
    if (!reason || reason.trim().length < 4) return;
    setBusy(`acc:${userId}`);
    const result = await apiRequest("/api/admin/security/global-controls", { method: "POST", body: { action: "resume_account", userId, orgId, reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not resume account.");
    else setNotice("Account resumed.");
    setBusy(null);
    router.refresh();
  }

  return (
    <div className="glass-card" style={{ display: "grid", gap: 12, borderColor: "rgba(239,68,68,.45)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <ShieldAlert size={16} color="#ef4444" />
        <h3 style={{ margin: 0 }}>Emergency global controls</h3>
      </div>
      <p className="faint" style={{ fontSize: 12, margin: 0 }}>Global kill switches apply independently of subscription settings. Every change requires elevated security permission and a recorded reason.</p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div style={{ display: "grid", gap: 8 }}>
        {CONTROLS.map((control) => {
          const disabled = controls[control.key] === true;
          return (
            <div key={control.key} className="list-row" style={{ padding: "8px 0" }}>
              <div>
                <div className="primary" style={{ fontSize: 12.5 }}>{control.label}</div>
                <div className="secondary" style={{ fontSize: 11 }}>Current: {disabled ? "DISABLED" : "enabled"}</div>
              </div>
              <button type="button" className={`btn btn-sm ${disabled ? "btn-soft" : "btn-danger"}`} disabled={busy !== null} onClick={() => void toggle(control.key, !disabled)}>
                {busy === control.key ? <Loader2 size={13} className="spin" /> : null} {disabled ? "Re-enable" : "Disable"}
              </button>
            </div>
          );
        })}
      </div>
      {suspendedAccounts.length > 0 && (
        <div>
          <h4 style={{ margin: "8px 0" }}>Suspended accounts</h4>
          {suspendedAccounts.map((account) => (
            <div key={String(account.id)} className="list-row">
              <div><div className="primary mono" style={{ fontSize: 12 }}>{text(account.user_id)}</div><div className="secondary">{text(account.reason)} - data preserved</div></div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void resumeAccount(String(account.user_id), String(account.org_id))}>Resume</button>
            </div>
          ))}
        </div>
      )}
      {workspaceStates.filter((state) => state.status === "quarantined").length > 0 && (
        <div>
          <h4 style={{ margin: "8px 0" }}>Quarantined workspaces</h4>
          {workspaceStates.filter((state) => state.status === "quarantined").map((state) => (
            <div key={String(state.id)} className="list-row">
              <div><div className="primary mono" style={{ fontSize: 12 }}>{text(state.org_id)}</div><div className="secondary">{text(state.reason)} - snapshots preserved</div></div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void restoreWorkspace(String(state.org_id))}>Restore</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
