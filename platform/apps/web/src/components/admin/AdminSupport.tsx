"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, TriangleAlert } from "lucide-react";
import type { SupportTicketRow } from "@getlayers/shared";
import { formatRelativeTime } from "@getlayers/ui";

export function AdminSupport({ tickets, orgNames }: { tickets: SupportTicketRow[]; orgNames: Record<string, string> }) {
  const router = useRouter();
  const [items, setItems] = useState(tickets);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function update(id: string, patch: { status?: SupportTicketRow["status"]; priority?: SupportTicketRow["priority"] }) {
    setBusy(id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/support/tickets/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not update the ticket.");
        return;
      }
      setItems((prev) => prev.map((ticket) => (ticket.id === id ? (json.data.ticket as SupportTicketRow) : ticket)));
      setNotice("Ticket updated and audited.");
      router.refresh();
    } catch {
      setError("Network error while updating the ticket.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {error && <div className="alert error" style={{ marginBottom: 14 }}><TriangleAlert size={15} /> {error}</div>}
      {notice && <div className="alert success" style={{ marginBottom: 14 }}><CheckCircle2 size={15} /> {notice}</div>}
      <div className="table-wrap">
        <table className="data-table" style={{ minWidth: 1000 }}>
          <thead>
            <tr>
              <th>Ticket</th>
              <th>Workspace</th>
              <th>Priority</th>
              <th>Created</th>
              <th style={{ textAlign: "right" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {items.map((ticket) => (
              <tr key={ticket.id}>
                <td style={{ maxWidth: 380 }}>
                  <div className="cell-main">{ticket.subject}</div>
                  <div className="cell-sub" style={{ whiteSpace: "normal" }}>{ticket.body.slice(0, 180)}{ticket.body.length > 180 ? "…" : ""}</div>
                </td>
                <td>{orgNames[ticket.org_id] ?? ticket.org_id.slice(0, 8)}</td>
                <td>
                  <select className="select" style={{ height: 34, padding: "0 28px 0 10px", fontSize: 12, width: "auto" }} value={ticket.priority} onChange={(event) => void update(ticket.id, { priority: event.target.value as SupportTicketRow["priority"] })} disabled={busy === ticket.id} aria-label="Priority">
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </td>
                <td style={{ whiteSpace: "nowrap" }}>{formatRelativeTime(ticket.created_at)}</td>
                <td>
                  <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8 }}>
                    {busy === ticket.id && <Loader2 size={14} className="spin" />}
                    <select className="select" style={{ height: 34, padding: "0 28px 0 10px", fontSize: 12, width: "auto" }} value={ticket.status} onChange={(event) => void update(ticket.id, { status: event.target.value as SupportTicketRow["status"] })} disabled={busy === ticket.id} aria-label="Status">
                      <option value="open">Open</option>
                      <option value="in_progress">In progress</option>
                      <option value="resolved">Resolved</option>
                      <option value="closed">Closed</option>
                    </select>
                  </div>
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={5} style={{ padding: 36, textAlign: "center", color: "var(--muted)" }}>No support tickets yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
