"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, Check, Loader2 } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

const PREF_TYPES = [
  "credits_spent",
  "credits_earned",
  "coupon_redeemed",
  "referral_conversion",
  "deployment_completed",
  "domain_verified",
  "subscription_changed",
  "security",
] as const;

export function NotificationsPanel({
  initial,
  preferenceRows,
}: {
  initial: Array<Record<string, unknown>>;
  preferenceRows: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [notifications, setNotifications] = useState(initial);
  const [preferences, setPreferences] = useState(preferenceRows);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isEnabled = (type: string, channel: "in_app" | "email"): boolean => {
    const row = preferences.find((item) => item.type === type && item.channel === channel);
    return row ? Boolean(row.enabled) : channel === "in_app";
  };

  async function markRead(id: string) {
    setBusy(`read:${id}`);
    setError(null);
    const result = await apiRequest("/api/notifications", { method: "POST", body: { id } });
    if (!result.ok) {
      setError(result.error ?? "Could not mark the notification as read.");
      setBusy(null);
      return;
    }
    setNotifications((rows) => rows.map((row) => (String(row.id) === id ? { ...row, read_at: new Date().toISOString() } : row)));
    setBusy(null);
    router.refresh();
  }

  async function togglePreference(type: string, channel: "in_app" | "email", enabled: boolean) {
    setBusy(`pref:${type}:${channel}`);
    setError(null);
    const result = await apiRequest<{ preferences: Array<Record<string, unknown>> }>("/api/notifications/preferences", {
      method: "POST",
      body: { type, channel, enabled },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not update the preference.");
      setBusy(null);
      return;
    }
    setPreferences(result.data?.preferences ?? []);
    setBusy(null);
  }

  return (
    <div style={{ display: "grid", gap: 22 }}>
      {error && <div className="alert error">{error}</div>}
      <section className="glass-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h3 style={{ margin: 0 }}><Bell size={15} style={{ verticalAlign: "-2px" }} /> Inbox</h3>
          <span className="badge">{notifications.filter((row) => !row.read_at).length} unread</span>
        </div>
        {notifications.length === 0 ? (
          <p className="muted" style={{ marginTop: 12 }}>No notifications yet. Billing, credit and deployment events will appear here.</p>
        ) : (
          <div style={{ marginTop: 12 }}>
            {notifications.map((row) => {
              const id = String(row.id);
              const unread = !row.read_at;
              return (
                <div key={id} className="list-row" style={{ opacity: unread ? 1 : 0.72 }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="primary">
                      {unread && <span className="dot" style={{ display: "inline-block", marginRight: 8 }} />}
                      {text(row.title)}
                    </div>
                    <div className="secondary">{text(row.body, "")}</div>
                    <div className="faint" style={{ fontSize: 11.5 }}>{text(row.type)} - {text(row.created_at)}</div>
                  </div>
                  {unread ? (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `read:${id}`} onClick={() => markRead(id)}>
                      {busy === `read:${id}` ? <Loader2 size={13} className="spin" /> : <Check size={13} />} Mark read
                    </button>
                  ) : (
                    <span className="badge success">Read</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="glass-card">
        <h3>Notification preferences</h3>
        <p>Choose which event types arrive in the app and by email. In-app notifications are always stored for audit; email delivery requires the email provider to be configured.</p>
        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table className="data-table" style={{ minWidth: 560 }}>
            <thead><tr><th>Event type</th><th>In-app</th><th>Email</th></tr></thead>
            <tbody>
              {PREF_TYPES.map((type) => (
                <tr key={type}>
                  <td className="mono" style={{ fontSize: 12.5 }}>{type}</td>
                  <td>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `pref:${type}:in_app`} onClick={() => togglePreference(type, "in_app", !isEnabled(type, "in_app"))}>
                      {isEnabled(type, "in_app") ? "Enabled" : "Disabled"}
                    </button>
                  </td>
                  <td>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `pref:${type}:email`} onClick={() => togglePreference(type, "email", !isEnabled(type, "email"))}>
                      {isEnabled(type, "email") ? "Enabled" : "Disabled"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
