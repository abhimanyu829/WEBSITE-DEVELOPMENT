"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, RotateCcw, Save, X } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminReferrals({
  programs,
  rules,
  conversions,
  rewards,
  fraudQueue,
  disputes,
}: {
  programs: Array<Record<string, unknown>>;
  rules: Array<Record<string, unknown>>;
  conversions: Array<Record<string, unknown>>;
  rewards: Array<Record<string, unknown>>;
  fraudQueue: Array<Record<string, unknown>>;
  disputes: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const firstProgram = programs[0];
  const [programId, setProgramId] = useState(firstProgram ? String(firstProgram.id) : "");
  const [status, setStatus] = useState(String(firstProgram?.status ?? "active"));
  const [policy, setPolicy] = useState(String(firstProgram?.attribution_policy ?? "first_touch"));
  const [windowDays, setWindowDays] = useState(String(firstProgram?.attribution_window_days ?? 30));
  const [riskThreshold, setRiskThreshold] = useState(String(firstProgram?.risk_threshold ?? 60));
  const [programReason, setProgramReason] = useState("");

  const [disputeId, setDisputeId] = useState(disputes[0] ? String(disputes[0].id) : "");
  const [disputeStatus, setDisputeStatus] = useState<"resolved" | "rejected">("resolved");
  const [resolution, setResolution] = useState("");

  const [paidRewardId, setPaidRewardId] = useState("");
  const [providerRef, setProviderRef] = useState("");
  const [paidReason, setPaidReason] = useState("");

  async function call(key: string, fn: () => Promise<{ ok: boolean; error: string | null }>, success: string) {
    setBusy(key);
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

  async function saveProgram(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("program", async () => {
      const result = await apiRequest("/api/admin/referrals", {
        method: "POST",
        body: {
          action: "update_program",
          programId,
          patch: {
            status,
            attributionPolicy: policy,
            attributionWindowDays: Number(windowDays) || 30,
            riskThreshold: Number(riskThreshold) || 60,
          },
          reason: programReason.trim(),
        },
      });
      return { ok: result.ok, error: result.error };
    }, "Referral program updated.");
    if (ok) setProgramReason("");
  }

  async function fraudDecision(conversionId: string, decision: "approve" | "reject") {
    const reason = window.prompt(`Reason to ${decision} this conversion (audited; elevated permission required)`);
    if (!reason || reason.trim().length < 4) return;
    await call(`fraud:${conversionId}`, async () => {
      const result = await apiRequest("/api/admin/referrals", {
        method: "POST",
        body: { action: "fraud_decision", conversionId, decision, reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, `Conversion ${decision === "approve" ? "approved" : "rejected"}.`);
  }

  async function resolveDispute(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("dispute", async () => {
      const result = await apiRequest("/api/admin/referrals", {
        method: "POST",
        body: { action: "resolve_dispute", disputeId, status: disputeStatus, resolution: resolution.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Dispute resolved.");
    if (ok) setResolution("");
  }

  async function reverseReward(rewardId: string) {
    const reason = window.prompt("Reason to reverse this reward (audited; elevated permission required)");
    if (!reason || reason.trim().length < 4) return;
    await call(`reverse:${rewardId}`, async () => {
      const result = await apiRequest("/api/admin/referrals", {
        method: "POST",
        body: { action: "reverse_reward", rewardId, reason: reason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Reward reversed.");
  }

  async function markPaid(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("paid", async () => {
      const result = await apiRequest("/api/admin/referrals", {
        method: "POST",
        body: { action: "mark_cash_paid", rewardId: paidRewardId, providerRef: providerRef.trim(), reason: paidReason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Cash reward marked paid.");
    if (ok) {
      setProviderRef("");
      setPaidReason("");
    }
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Referral program</h3>
          {programs.length === 0 ? (
            <p className="muted">No referral program seeded.</p>
          ) : (
            <form onSubmit={saveProgram} className="form-grid" style={{ marginTop: 12 }}>
              <div className="field">
                <label htmlFor="rp-program">Program</label>
                <select id="rp-program" className="select" value={programId} onChange={(event) => setProgramId(event.target.value)}>
                  {programs.map((program) => <option key={String(program.id)} value={String(program.id)}>{text(program.name ?? program.key)}</option>)}
                </select>
              </div>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="rp-status">Status</label>
                  <select id="rp-status" className="select" value={status} onChange={(event) => setStatus(event.target.value)}>
                    <option value="active">active</option>
                    <option value="paused">paused</option>
                    <option value="disabled">disabled</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="rp-policy">Attribution policy</label>
                  <select id="rp-policy" className="select" value={policy} onChange={(event) => setPolicy(event.target.value)}>
                    <option value="first_touch">first_touch</option>
                    <option value="last_touch">last_touch</option>
                  </select>
                </div>
              </div>
              <div className="form-row">
                <div className="field"><label htmlFor="rp-window">Attribution window (days)</label><input id="rp-window" className="input" type="number" min={1} max={365} value={windowDays} onChange={(event) => setWindowDays(event.target.value)} /></div>
                <div className="field"><label htmlFor="rp-risk">Risk threshold</label><input id="rp-risk" className="input" type="number" min={0} max={100} value={riskThreshold} onChange={(event) => setRiskThreshold(event.target.value)} /></div>
              </div>
              <div className="field"><label htmlFor="rp-reason">Reason (audited)</label><input id="rp-reason" className="input" value={programReason} onChange={(event) => setProgramReason(event.target.value)} /></div>
              <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy === "program" || programReason.trim().length < 4}>{busy === "program" ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save program</button></div>
            </form>
          )}
        </section>

        <section className="glass-card">
          <h3>Program rules</h3>
          {rules.length === 0 ? (
            <p className="muted">No rules configured.</p>
          ) : (
            <div style={{ marginTop: 8 }}>
              {rules.map((rule) => (
                <div key={String(rule.id)} className="list-row">
                  <div>
                    <div className="primary">{text(rule.rule_type ?? rule.name)}</div>
                    <div className="secondary mono" style={{ fontSize: 11 }}>{JSON.stringify(rule.config ?? rule.value ?? {})}</div>
                  </div>
                  <span className={`badge ${rule.active === false ? "" : "success"}`}>{rule.active === false ? "inactive" : "active"}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="glass-card">
        <h3>Fraud review queue</h3>
        <p>Conversions above the risk threshold or flagged by velocity checks wait here for an admin decision.</p>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 880 }}>
            <thead><tr><th>Workspace</th><th>Order</th><th>Revenue</th><th>Risk score</th><th>Reasons</th><th>Status</th><th /></tr></thead>
            <tbody>
              {fraudQueue.map((row) => {
                const id = String(row.id);
                const conversion = conversions.find((item) => String(item.id) === id) ?? row;
                const status = String(conversion.status ?? row.status ?? "pending");
                return (
                  <tr key={id}>
                    <td className="mono" style={{ fontSize: 11.5 }}>{text(conversion.org_id ?? row.org_id).slice(0, 14)}...</td>
                    <td className="mono">{text(conversion.order_id ?? row.order_id, "-")}</td>
                    <td>Rs {Number(conversion.revenue ?? row.revenue ?? 0).toLocaleString("en-IN")}</td>
                    <td>{text(conversion.risk_score ?? row.risk_score, "0")}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(conversion.risk_reasons ?? row.risk_reasons ?? [])}</td>
                    <td><span className={`badge ${status === "approved" ? "success" : status === "rejected" ? "danger" : "warn"}`}>{status}</span></td>
                    <td>
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `fraud:${id}`} onClick={() => fraudDecision(id, "approve")}><Check size={13} /> Approve</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `fraud:${id}`} onClick={() => fraudDecision(id, "reject")}><X size={13} /> Reject</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {fraudQueue.length === 0 && <tr><td colSpan={7} className="muted">No conversions awaiting fraud review.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Disputes</h3>
          {disputes.length === 0 ? (
            <p className="muted">No disputes opened.</p>
          ) : (
            <div style={{ marginTop: 8 }}>
              {disputes.map((dispute) => (
                <div key={String(dispute.id)} className="list-row">
                  <div>
                    <div className="primary">{text(dispute.reason)}</div>
                    <div className="secondary">{text(dispute.resolution, "Awaiting review")} - {text(dispute.created_at, "-")}</div>
                  </div>
                  <span className={`badge ${dispute.status === "resolved" ? "success" : dispute.status === "rejected" ? "danger" : "warn"}`}>{text(dispute.status)}</span>
                </div>
              ))}
            </div>
          )}
          {disputes.some((dispute) => dispute.status === "open" || dispute.status === "pending") && (
            <form onSubmit={resolveDispute} className="form-grid" style={{ marginTop: 14 }}>
              <div className="field">
                <label htmlFor="dr-dispute">Dispute</label>
                <select id="dr-dispute" className="select" value={disputeId} onChange={(event) => setDisputeId(event.target.value)}>
                  <option value="">Select a dispute</option>
                  {disputes.map((dispute) => <option key={String(dispute.id)} value={String(dispute.id)}>{text(dispute.reason).slice(0, 60)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="dr-status">Status</label>
                <select id="dr-status" className="select" value={disputeStatus} onChange={(event) => setDisputeStatus(event.target.value as "resolved" | "rejected")}>
                  <option value="resolved">resolved</option>
                  <option value="rejected">rejected</option>
                </select>
              </div>
              <div className="field"><label htmlFor="dr-resolution">Resolution (audited)</label><textarea id="dr-resolution" className="textarea" rows={2} value={resolution} onChange={(event) => setResolution(event.target.value)} /></div>
              <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy === "dispute" || !disputeId || resolution.trim().length < 4}>{busy === "dispute" ? <Loader2 size={14} className="spin" /> : null} Resolve dispute</button></div>
            </form>
          )}
        </section>

        <section className="glass-card">
          <h3>Rewards</h3>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data-table" style={{ minWidth: 560 }}>
              <thead><tr><th>Type</th><th>Amount</th><th>Status</th><th /></tr></thead>
              <tbody>
                {rewards.slice(0, 20).map((reward) => (
                  <tr key={String(reward.id)}>
                    <td>{text(reward.reward_type ?? reward.type)}</td>
                    <td>{text(reward.amount ?? reward.credits, "0")}</td>
                    <td><span className={`badge ${reward.status === "paid" || reward.status === "credited" ? "success" : reward.status === "reversed" ? "danger" : "warn"}`}>{text(reward.status)}</span></td>
                    <td>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `reverse:${String(reward.id)}` || reward.status === "reversed"} onClick={() => reverseReward(String(reward.id))}>
                        <RotateCcw size={13} /> Reverse
                      </button>
                    </td>
                  </tr>
                ))}
                {rewards.length === 0 && <tr><td colSpan={4} className="muted">No rewards yet.</td></tr>}
              </tbody>
            </table>
          </div>
          <h4 style={{ margin: "16px 0 8px" }}>Mark a cash reward paid</h4>
          <form onSubmit={markPaid} className="form-grid">
            <div className="field">
              <label htmlFor="mp-reward">Cash reward</label>
              <select id="mp-reward" className="select" value={paidRewardId} onChange={(event) => setPaidRewardId(event.target.value)}>
                <option value="">Select reward</option>
                {rewards.filter((reward) => reward.status === "pending" || reward.status === "approved").map((reward) => (
                  <option key={String(reward.id)} value={String(reward.id)}>{text(reward.reward_type ?? reward.type)} - {text(reward.amount ?? reward.credits)}</option>
                ))}
              </select>
            </div>
            <div className="field"><label htmlFor="mp-ref">Provider reference (UTR / payout id)</label><input id="mp-ref" className="input mono" value={providerRef} onChange={(event) => setProviderRef(event.target.value)} /></div>
            <div className="field"><label htmlFor="mp-reason">Reason (audited)</label><input id="mp-reason" className="input" value={paidReason} onChange={(event) => setPaidReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy === "paid" || !paidRewardId || !providerRef.trim() || paidReason.trim().length < 4}>{busy === "paid" ? <Loader2 size={14} className="spin" /> : null} Mark paid</button></div>
          </form>
        </section>
      </div>
    </div>
  );
}
