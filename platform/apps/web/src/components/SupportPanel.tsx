"use client";

import { useState } from "react";
import { CheckCircle2, LifeBuoy, Loader2, Plus, TriangleAlert } from "lucide-react";
import type { SupportTicketRow } from "@getlayers/shared";
import { formatRelativeTime } from "@getlayers/ui";

export function SupportPanel({ initialTickets }: { initialTickets: SupportTicketRow[] }) {
  const [tickets, setTickets] = useState(initialTickets);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<SupportTicketRow["priority"]>("normal");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/support/tickets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subject, body, priority }) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not create the ticket.");
        return;
      }
      setTickets((prev) => [json.data.ticket as SupportTicketRow, ...prev]);
      setSubject("");
      setBody("");
      setPriority("normal");
      setNotice("Ticket created. Our team replies by email; you can track status here.");
    } catch {
      setError("Network error while creating the ticket.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {error && <div className="alert error"><TriangleAlert size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {error}</div>}
      {notice && <div className="alert success"><CheckCircle2 size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {notice}</div>}
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
            <LifeBuoy size={17} />
            <h3 style={{ margin: 0 }}>Open a support ticket</h3>
          </div>
          <form className="form-grid" onSubmit={submit}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="ticket-subject">Subject</label>
                <input id="ticket-subject" className="input" value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="Brief summary of the issue" maxLength={120} />
              </div>
              <div className="field">
                <label htmlFor="ticket-priority">Priority</label>
                <select id="ticket-priority" className="select" value={priority} onChange={(event) => setPriority(event.target.value as SupportTicketRow["priority"])}>
                  <option value="low">Low</option>
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="ticket-body">What happened?</label>
              <textarea id="ticket-body" className="textarea" value={body} onChange={(event) => setBody(event.target.value)} placeholder="Include the project name, what you expected and what happened. Never include passwords, API keys or full card numbers." maxLength={4000} />
              <span className="hint">Tickets are visible to platform admins for your workspace. We reply via the email on your account.</span>
            </div>
            <div>
              <button type="submit" className="btn btn-primary" disabled={busy || subject.trim().length < 4 || body.trim().length < 10}>
                {busy ? <Loader2 size={15} className="spin" /> : <Plus size={15} />} {busy ? "Sending…" : "Create ticket"}
              </button>
            </div>
          </form>
        </section>
        <section className="glass-card">
          <h3>Before you write</h3>
          <p style={{ marginBottom: 14 }}>Many issues are solved instantly by these checks:</p>
          <ul className="prose" style={{ paddingLeft: 18, margin: 0, fontSize: 13.5 }}>
            <li>Deployment failed? Open the deployment log in the Studio history, then retry.</li>
            <li>AI edit rejected? Confirm the model is enabled for your plan (Dashboard → Billing).</li>
            <li>MCP auth failing? Revoke and recreate the key in Dashboard → MCP.</li>
            <li>Payment issue? Include the Razorpay payment id, never card details.</li>
          </ul>
        </section>
      </div>
      <section className="glass-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>Your tickets</h3>
          <span className="badge">{tickets.length} ticket{tickets.length === 1 ? "" : "s"}</span>
        </div>
        {tickets.length === 0 ? (
          <div className="empty-state" style={{ padding: "32px 20px" }}>
            <h3 style={{ fontSize: 18 }}>No tickets yet.</h3>
            <p>When you need help, create a ticket above and track its status here.</p>
          </div>
        ) : (
          <div className="table-wrap" style={{ border: 0 }}>
            <table className="data-table" style={{ minWidth: 680 }}>
              <thead>
                <tr>
                  <th>Subject</th>
                  <th>Priority</th>
                  <th>Status</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {tickets.map((ticket) => (
                  <tr key={ticket.id}>
                    <td>
                      <div className="cell-main">{ticket.subject}</div>
                      <div className="cell-sub" style={{ maxWidth: 360, whiteSpace: "normal" }}>{ticket.body.slice(0, 140)}{ticket.body.length > 140 ? "…" : ""}</div>
                    </td>
                    <td><span className={`badge ${ticket.priority === "urgent" || ticket.priority === "high" ? "warn" : ""}`} style={{ textTransform: "capitalize" }}>{ticket.priority}</span></td>
                    <td><span className={`badge ${ticket.status === "resolved" || ticket.status === "closed" ? "success" : ticket.status === "in_progress" ? "info" : "warn"}`} style={{ textTransform: "capitalize" }}>{ticket.status.replace("_", " ")}</span></td>
                    <td>{formatRelativeTime(ticket.created_at)}</td>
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
