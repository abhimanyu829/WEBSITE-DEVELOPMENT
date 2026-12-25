"use client";

import { useState } from "react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminDeploymentSimulate() {
  const [plan, setPlan] = useState("pro");
  const [orgId, setOrgId] = useState("");
  const [memoryMb, setMemoryMb] = useState("1024");
  const [algorithm, setAlgorithm] = useState("least_load");
  const [affinityKey, setAffinityKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);

  async function run(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const params = new URLSearchParams({ plan, memoryMb, algorithm });
    if (orgId.trim()) params.set("orgId", orgId.trim());
    if (affinityKey.trim()) params.set("affinityKey", affinityKey.trim());
    const response = await apiRequest<Record<string, unknown>>(`/api/admin/deployment/targets/simulate?${params.toString()}`);
    if (!response.ok) {
      setError(response.error ?? "Simulation failed.");
      setResult(null);
      setBusy(false);
      return;
    }
    setResult(response.data);
    setBusy(false);
  }

  const decision = result?.decision as Record<string, unknown> | null | undefined;
  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      <form onSubmit={run} className="glass-card" style={{ display: "grid", gap: 12 }}>
        <h3>Routing simulator (read-only)</h3>
        <div className="form-grid">
          <div className="field"><label htmlFor="sim-plan">Plan</label><select id="sim-plan" className="select" value={plan} onChange={(e) => setPlan(e.target.value)}><option value="free">free</option><option value="starter">starter</option><option value="pro">pro</option><option value="business">business (Plus)</option><option value="enterprise">enterprise</option></select></div>
          <div className="field"><label htmlFor="sim-org">Org ID (optional, uses real overrides)</label><input id="sim-org" className="input" value={orgId} onChange={(e) => setOrgId(e.target.value)} /></div>
          <div className="field"><label htmlFor="sim-mem">Memory MB</label><input id="sim-mem" className="input" value={memoryMb} onChange={(e) => setMemoryMb(e.target.value)} /></div>
          <div className="field"><label htmlFor="sim-algo">Algorithm</label><select id="sim-algo" className="select" value={algorithm} onChange={(e) => setAlgorithm(e.target.value)}><option value="least_load">least_load</option><option value="least_connections">least_connections</option><option value="weighted_round_robin">weighted_round_robin</option><option value="affinity">affinity</option></select></div>
          <div className="field"><label htmlFor="sim-aff">Affinity key (optional)</label><input id="sim-aff" className="input" value={affinityKey} onChange={(e) => setAffinityKey(e.target.value)} /></div>
        </div>
        <div><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Simulating..." : "Simulate routing"}</button></div>
      </form>
      {result && (
        <section className="glass-card">
          <h3>Decision</h3>
          {result.ok === true && decision ? (
            <div style={{ display: "grid", gap: 8 }}>
              <div><strong>Target:</strong> {text(decision.targetKey)} {decision.adapterKey ? `· adapter ${text(decision.adapterKey)}` : ""} {decision.server ? `· server ${text((decision.server as Record<string, unknown>).name)}` : ""}</div>
              <div><strong>Reason:</strong> {text(decision.selectionReason)} · algorithm {text(decision.algorithm, "-")}</div>
              <div><strong>Trace:</strong> <span className="mono" style={{ fontSize: 11 }}>{JSON.stringify(decision.trace ?? [])}</span></div>
            </div>
          ) : (
            <div className="alert error">{String((result.error as Record<string, unknown> | undefined)?.code ?? "ERROR")}: {String((result.error as Record<string, unknown> | undefined)?.message ?? "Routing denied")}</div>
          )}
          <pre className="mono" style={{ fontSize: 11, overflow: "auto", marginTop: 12, maxHeight: 420 }}>{JSON.stringify(result, null, 2)}</pre>
        </section>
      )}
    </div>
  );
}
