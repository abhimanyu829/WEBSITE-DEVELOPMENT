"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Search, RotateCcw, Wallet } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface BalanceView {
  total: number;
  reserved: number;
  available: number;
  wallets: Array<{ walletType: string; balance: number; reserved: number; available: number }>;
}

export function AdminUsers({
  users,
  orgs,
}: {
  users: Array<Record<string, unknown>>;
  orgs: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [orgId, setOrgId] = useState(String(orgs[0]?.orgId ?? ""));
  const [balance, setBalance] = useState<BalanceView | null>(null);
  const [ledger, setLedger] = useState<Array<Record<string, unknown>>>([]);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [grantAmount, setGrantAmount] = useState("1000");
  const [grantUserId, setGrantUserId] = useState("");
  const [grantExpires, setGrantExpires] = useState("");
  const [grantReason, setGrantReason] = useState("");

  const [reverseLedgerId, setReverseLedgerId] = useState("");
  const [reverseReason, setReverseReason] = useState("");

  async function lookup(target?: string) {
    const id = (target ?? orgId).trim();
    if (!id) return;
    setLookupBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ balance: BalanceView | null; ledger: Array<Record<string, unknown>> }>(`/api/admin/credits?orgId=${encodeURIComponent(id)}`);
    if (!result.ok) {
      setError(result.error ?? "Could not load credits for this workspace.");
      setLookupBusy(false);
      return;
    }
    setBalance(result.data?.balance ?? null);
    setLedger(result.data?.ledger ?? []);
    setLookupBusy(false);
  }

  async function grant(event: React.FormEvent) {
    event.preventDefault();
    setBusy("grant");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ ledgerId: string; idempotent: boolean }>("/api/admin/credits", {
      method: "POST",
      body: {
        action: "grant_promotional",
        orgId: orgId.trim(),
        ...(grantUserId.trim() ? { userId: grantUserId.trim() } : {}),
        amount: Number(grantAmount),
        reason: grantReason.trim(),
        ...(grantExpires ? { expiresAt: new Date(grantExpires).toISOString() } : {}),
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not grant promotional credits. Elevated permission is required.");
      setBusy(null);
      return;
    }
    setNotice(`Granted promotional credits${result.data?.idempotent ? " (idempotent replay)" : ""}. Ledger id ${result.data?.ledgerId ?? ""}.`);
    setGrantReason("");
    setBusy(null);
    await lookup(orgId);
    router.refresh();
  }

  async function reverse(event: React.FormEvent) {
    event.preventDefault();
    if (!window.confirm("Reverse this ledger entry? A compensating entry is appended; the original row is never edited or deleted.")) return;
    setBusy("reverse");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ reversalLedgerId: string; amount: number }>("/api/admin/credits", {
      method: "POST",
      body: { action: "reverse_entry", orgId: orgId.trim(), ledgerId: reverseLedgerId, reason: reverseReason.trim() },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not reverse the ledger entry.");
      setBusy(null);
      return;
    }
    setNotice(`Reversal entry ${result.data?.reversalLedgerId ?? ""} appended for ${result.data?.amount ?? 0} credits.`);
    setReverseLedgerId("");
    setReverseReason("");
    setBusy(null);
    await lookup(orgId);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <section className="glass-card">
        <h3>People & memberships</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 820 }}>
            <thead><tr><th>User</th><th>Workspace</th><th>Role</th><th>Plan</th><th>Status</th></tr></thead>
            <tbody>
              {users.slice(0, 100).map((user) => (
                <tr key={String(user.id ?? `${String(user.user_id)}:${String(user.org_id)}`)}>
                  <td><div className="cell-main">{text(user.display_name ?? user.email ?? user.user_id)}</div><div className="cell-sub mono">{text(user.user_id ?? user.id)}</div></td>
                  <td><div className="cell-main">{text(user.orgName ?? user.org_id)}</div><div className="cell-sub mono">{text(user.org_id).slice(0, 14)}...</div></td>
                  <td>{text(user.role)}</td>
                  <td>{text(user.orgPlan, "-")}</td>
                  <td><span className={`badge ${user.status === "active" || !user.status ? "success" : "warn"}`}>{text(user.status, "active")}</span></td>
                </tr>
              ))}
              {users.length === 0 && <tr><td colSpan={5} className="muted">No memberships found.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="glass-card">
        <h3><Wallet size={15} style={{ verticalAlign: "-2px" }} /> Credits lookup & adjustments</h3>
        <p>Inspect wallet balances and the append-only ledger, grant promotional credits and reverse entries with compensating rows. Elevated permission and a reason are required for mutations.</p>
        <div className="form-row" style={{ marginTop: 12, alignItems: "end" }}>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="au-org">Workspace</label>
            <select id="au-org" className="select" value={orgId} onChange={(event) => setOrgId(event.target.value)}>
              <option value="">Select a workspace</option>
              {orgs.map((org) => (
                <option key={String(org.orgId)} value={String(org.orgId)}>{text(org.name)} ({text(org.slug)})</option>
              ))}
            </select>
          </div>
          <button type="button" className="btn btn-primary btn-sm" disabled={lookupBusy || !orgId} onClick={() => lookup()}>
            {lookupBusy ? <Loader2 size={14} className="spin" /> : <Search size={14} />} Load credits
          </button>
        </div>

        {balance && (
          <>
            <div className="usage-grid" style={{ margin: "16px 0" }}>
              <div className="usage-card"><div className="usage-card-head"><span>Total</span><b>{balance.total.toLocaleString("en-IN")}</b></div></div>
              <div className="usage-card"><div className="usage-card-head"><span>Reserved</span><b>{balance.reserved.toLocaleString("en-IN")}</b></div></div>
              <div className="usage-card"><div className="usage-card-head"><span>Available</span><b>{balance.available.toLocaleString("en-IN")}</b></div></div>
              <div className="usage-card"><div className="usage-card-head"><span>Wallets</span><b>{balance.wallets.length}</b></div></div>
            </div>
            <div className="table-wrap">
              <table className="data-table" style={{ minWidth: 640 }}>
                <thead><tr><th>When</th><th>Type</th><th>Wallet</th><th>Amount</th><th>Balance after</th><th>Reason</th><th /></tr></thead>
                <tbody>
                  {ledger.slice(0, 50).map((row) => (
                    <tr key={String(row.id)}>
                      <td style={{ whiteSpace: "nowrap" }}>{text(row.created_at, "-").slice(0, 19).replace("T", " ")}</td>
                      <td>{text(row.entry_type ?? row.operation_type)}</td>
                      <td>{text(row.wallet_type)}</td>
                      <td>{Number(row.amount ?? 0).toLocaleString("en-IN")}</td>
                      <td>{text(row.balance_after ?? row.balance, "-")}</td>
                      <td>{text(row.reason ?? row.description, "-")}</td>
                      <td>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setReverseLedgerId(String(row.id)); setReverseReason(""); }}>Select</button>
                      </td>
                    </tr>
                  ))}
                  {ledger.length === 0 && <tr><td colSpan={7} className="muted">No ledger entries for this workspace.</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Grant promotional credits</h3>
          <form onSubmit={grant} className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-row">
              <div className="field"><label htmlFor="gr-amount">Amount</label><input id="gr-amount" className="input" type="number" min={1} value={grantAmount} onChange={(event) => setGrantAmount(event.target.value)} /></div>
              <div className="field"><label htmlFor="gr-user">User ID (optional)</label><input id="gr-user" className="input mono" value={grantUserId} onChange={(event) => setGrantUserId(event.target.value)} /></div>
            </div>
            <div className="field"><label htmlFor="gr-expires">Expires (optional)</label><input id="gr-expires" className="input" type="datetime-local" value={grantExpires} onChange={(event) => setGrantExpires(event.target.value)} /></div>
            <div className="field"><label htmlFor="gr-reason">Reason (audited)</label><input id="gr-reason" className="input" value={grantReason} onChange={(event) => setGrantReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy === "grant" || !orgId.trim() || Number(grantAmount) <= 0 || grantReason.trim().length < 4}>{busy === "grant" ? <Loader2 size={14} className="spin" /> : null} Grant</button></div>
          </form>
        </section>

        <section className="glass-card">
          <h3>Reverse a ledger entry</h3>
          <p>Select a ledger row above, then record a reason. The reversal is a new compensating entry.</p>
          <form onSubmit={reverse} className="form-grid" style={{ marginTop: 12 }}>
            <div className="field"><label htmlFor="rv-ledger">Ledger entry id</label><input id="rv-ledger" className="input mono" value={reverseLedgerId} onChange={(event) => setReverseLedgerId(event.target.value)} /></div>
            <div className="field"><label htmlFor="rv-reason">Reason (audited)</label><input id="rv-reason" className="input" value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-danger btn-sm" disabled={busy === "reverse" || !orgId.trim() || !reverseLedgerId || reverseReason.trim().length < 4}>{busy === "reverse" ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} Reverse entry</button></div>
          </form>
        </section>
      </div>
    </div>
  );
}
