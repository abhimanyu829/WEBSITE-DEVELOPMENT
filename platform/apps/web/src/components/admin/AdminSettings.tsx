"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save, UserCog } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminSettings({
  settings,
  publicSettings,
  impersonations,
}: {
  settings: Array<Record<string, unknown>>;
  publicSettings: Array<Record<string, unknown>>;
  impersonations: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [key, setKey] = useState(String(settings[0]?.key ?? ""));
  const [value, setValue] = useState(JSON.stringify(settings[0]?.value ?? {}, null, 2));
  const [description, setDescription] = useState(String(settings[0]?.description ?? ""));
  const [reason, setReason] = useState("");

  const [targetUserId, setTargetUserId] = useState("");
  const [impOrgId, setImpOrgId] = useState("");
  const [impReason, setImpReason] = useState("");
  const [ttlMinutes, setTtlMinutes] = useState("30");
  const [endSessionId, setEndSessionId] = useState("");
  const [endReason, setEndReason] = useState("");

  function loadSetting(selectedKey: string) {
    setKey(selectedKey);
    const row = settings.find((item) => item.key === selectedKey);
    setValue(JSON.stringify(row?.value ?? {}, null, 2));
    setDescription(String(row?.description ?? ""));
  }

  async function call(k: string, fn: () => Promise<{ ok: boolean; error: string | null }>, success: string) {
    setBusy(k);
    setError(null);
    setNotice(null);
    const result = await fn();
    if (!result.ok) {
      setError(result.error ?? "Action failed.");
      setBusy(null);
      return false;
    }
    setNotice(success);
    setBusy(null);
    router.refresh();
    return true;
  }

  async function saveSetting(event: React.FormEvent) {
    event.preventDefault();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(value) as Record<string, unknown>;
    } catch {
      setError("Setting value must be a valid JSON object.");
      return;
    }
    const ok = await call("save", async () => {
      const result = await apiRequest("/api/admin/settings", {
        method: "PUT",
        body: { key: key.trim(), value: parsed, description: description.trim() || null, reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Setting saved. Elevated permission and reason were required.");
    if (ok) setReason("");
  }

  async function startImpersonation(event: React.FormEvent) {
    event.preventDefault();
    if (!window.confirm("Record a support-access intent for this user? This is an audited record only; it does not mint credentials or bypass Clerk authentication.")) return;
    const ok = await call("impersonate", async () => {
      const result = await apiRequest("/api/admin/impersonation", {
        method: "POST",
        body: {
          action: "start",
          targetUserId: targetUserId.trim(),
          ...(impOrgId.trim() ? { orgId: impOrgId.trim() } : {}),
          reason: impReason.trim(),
          ttlMinutes: Number(ttlMinutes) || 30,
        },
      });
      return { ok: result.ok, error: result.error };
    }, "Impersonation audit session recorded.");
    if (ok) {
      setTargetUserId("");
      setImpReason("");
      setImpOrgId("");
    }
  }

  async function endImpersonation(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("end", async () => {
      const result = await apiRequest("/api/admin/impersonation", {
        method: "POST",
        body: { action: "end", sessionId: endSessionId, reason: endReason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Impersonation audit session ended.");
    if (ok) {
      setEndSessionId("");
      setEndReason("");
    }
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <section className="glass-card">
        <h3>System settings</h3>
        <p>Typed JSON settings. Updates require elevated admin permission and a reason and apply on the next request.</p>
        <form onSubmit={saveSetting} className="form-grid" style={{ marginTop: 12 }}>
          <div className="field">
            <label htmlFor="as-key">Key</label>
            <select id="as-key" className="select" value={key} onChange={(event) => loadSetting(event.target.value)}>
              <option value="">Select or type below</option>
              {settings.map((row) => <option key={String(row.key)} value={String(row.key)}>{text(row.key)}</option>)}
              {publicSettings.filter((row) => !settings.some((s) => s.key === row.key)).map((row) => <option key={`pub:${String(row.key)}`} value={String(row.key)}>{text(row.key)} (public)</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="as-key-input">Custom key</label>
            <input id="as-key-input" className="input mono" value={key} onChange={(event) => setKey(event.target.value)} placeholder="support_hours" />
          </div>
          <div className="field"><label htmlFor="as-value">Value (JSON object)</label><textarea id="as-value" className="textarea mono" rows={5} value={value} onChange={(event) => setValue(event.target.value)} /></div>
          <div className="field"><label htmlFor="as-desc">Description</label><input id="as-desc" className="input" value={description} onChange={(event) => setDescription(event.target.value)} /></div>
          <div className="field"><label htmlFor="as-reason">Reason (audited)</label><input id="as-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy === "save" || !key.trim() || reason.trim().length < 4}>{busy === "save" ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save setting</button></div>
        </form>
        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table className="data-table" style={{ minWidth: 700 }}>
            <thead><tr><th>Key</th><th>Value</th><th>Description</th><th>Updated</th></tr></thead>
            <tbody>
              {[...settings, ...publicSettings.filter((row) => !settings.some((s) => s.key === row.key))].map((row) => (
                <tr key={String(row.key)}>
                  <td className="mono">{text(row.key)}</td>
                  <td className="mono" style={{ fontSize: 11, maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{JSON.stringify(row.value ?? {})}</td>
                  <td>{text(row.description, "-")}</td>
                  <td>{text(row.updated_at ?? row.created_at, "-")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="glass-card">
        <h3><UserCog size={15} style={{ verticalAlign: "-2px" }} /> Support access audit records</h3>
        <p>Impersonation sessions here are audited support-access intents only. They do not mint credentials or bypass Clerk authentication and expire automatically.</p>
        <div className="dash-panels" style={{ marginTop: 12 }}>
          <form onSubmit={startImpersonation} className="form-grid">
            <div className="form-row">
              <div className="field"><label htmlFor="im-user">Target user ID</label><input id="im-user" className="input mono" value={targetUserId} onChange={(event) => setTargetUserId(event.target.value)} placeholder="user_..." /></div>
              <div className="field"><label htmlFor="im-org">Workspace ID (optional)</label><input id="im-org" className="input mono" value={impOrgId} onChange={(event) => setImpOrgId(event.target.value)} /></div>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="im-ttl">TTL minutes</label><input id="im-ttl" className="input" type="number" min={5} max={120} value={ttlMinutes} onChange={(event) => setTtlMinutes(event.target.value)} /></div>
              <div className="field"><label htmlFor="im-reason">Reason (audited)</label><input id="im-reason" className="input" value={impReason} onChange={(event) => setImpReason(event.target.value)} /></div>
            </div>
            <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy === "impersonate" || !targetUserId.trim() || impReason.trim().length < 4}>{busy === "impersonate" ? <Loader2 size={14} className="spin" /> : null} Record session</button></div>
          </form>
          <form onSubmit={endImpersonation} className="form-grid">
            <div className="field"><label htmlFor="im-end">Active session</label><select id="im-end" className="select" value={endSessionId} onChange={(event) => setEndSessionId(event.target.value)}><option value="">Select a session</option>{impersonations.filter((row) => !row.ended_at).map((row) => <option key={String(row.id)} value={String(row.id)}>{text(row.target_user_id)} - expires {text(row.expires_at, "-")}</option>)}</select></div>
            <div className="field"><label htmlFor="im-end-reason">Reason (audited)</label><input id="im-end-reason" className="input" value={endReason} onChange={(event) => setEndReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-ghost btn-sm" disabled={busy === "end" || !endSessionId || endReason.trim().length < 4}>{busy === "end" ? <Loader2 size={14} className="spin" /> : null} End session</button></div>
          </form>
        </div>
        {impersonations.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 14 }}>
            <table className="data-table" style={{ minWidth: 760 }}>
              <thead><tr><th>Started</th><th>Admin</th><th>Target</th><th>Reason</th><th>Expires</th><th>Ended</th></tr></thead>
              <tbody>
                {impersonations.slice(0, 30).map((row) => (
                  <tr key={String(row.id)}>
                    <td>{text(row.created_at, "-")}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{text(row.admin_user_id, "-").slice(0, 14)}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{text(row.target_user_id, "-").slice(0, 14)}</td>
                    <td>{text(row.reason)}</td>
                    <td>{text(row.expires_at, "-")}</td>
                    <td>{row.ended_at ? text(row.ended_at) : <span className="badge warn">open</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
