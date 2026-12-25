"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Flag, Loader2, Plus, TriangleAlert } from "lucide-react";
import type { FeatureFlagRow } from "@getlayers/shared";
import { formatRelativeTime } from "@getlayers/ui";

const FLAG_EFFECT: Record<string, string> = {
  deployments: "Allows projects to publish. When off, publish is blocked and the Studio shows a warning.",
  mcp: "Allows MCP tool calls for entitled workspaces. When off, every call is denied with FORBIDDEN.",
  premium_models: "Allows external (non-built-in) AI models for Pro and Full Stack. When off, only the built-in engine can run.",
  maintenance_mode: "Pauses new projects and AI edits with a clear message. Existing sites stay online.",
  self_serve_signup: "Informational switch for the sign-up surface; Clerk still controls account creation.",
};

export function AdminFlags({ flags }: { flags: FeatureFlagRow[] }) {
  const router = useRouter();
  const [items, setItems] = useState(flags);
  const [group, setGroup] = useState("");
  const [label, setLabel] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setItems(flags);
  }, [flags]);

  async function putFlag(key: string, enabled: boolean, description: string | undefined, busyKey: string, successMessage: string) {
    setBusy(busyKey);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/flags/${encodeURIComponent(key)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, ...(description !== undefined ? { description } : {}) }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not update the flag.");
        setBusy(null);
        return;
      }
      const saved = json.data.flag as FeatureFlagRow;
      setItems((prev) => {
        const exists = prev.some((item) => item.key === saved.key);
        return exists ? prev.map((item) => (item.key === saved.key ? saved : item)) : [...prev, saved].sort((a, b) => a.key.localeCompare(b.key));
      });
      setNotice(successMessage);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while updating the flag.");
      setBusy(null);
    }
  }

  async function addFlag(event: React.FormEvent) {
    event.preventDefault();
    const key = group.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{2,39}$/.test(key)) {
      setError("Flag key must be 3–40 characters: lowercase letters, numbers and underscores, starting with a letter (e.g. figma_sync).");
      return;
    }
    if (!newDescription.trim()) {
      setError("Add a short description so other admins know what the flag controls.");
      return;
    }
    await putFlag(key, false, newDescription.trim(), "add", `Feature flag “${key}” created (off by default). Toggle it on when ready.`);
    setGroup("");
    setNewDescription("");
  }

  return (
    <>
      {error && <div className="alert error" style={{ marginBottom: 16 }}><TriangleAlert size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {error}</div>}
      {notice && <div className="alert success" style={{ marginBottom: 16 }}><CheckCircle2 size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {notice}</div>}

      <div className="table-wrap" style={{ marginBottom: 18 }}>
        <table className="data-table" style={{ minWidth: 800 }}>
          <thead>
            <tr>
              <th>Flag</th>
              <th>What it controls</th>
              <th>Updated</th>
              <th style={{ textAlign: "right" }}>State</th>
            </tr>
          </thead>
          <tbody>
            {items.map((flag) => (
              <tr key={flag.key}>
                <td>
                  <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                    <span className="badge" style={{ width: 28, height: 28, padding: 0, justifyContent: "center", borderRadius: 9 }}>
                      <Flag size={13} />
                    </span>
                    <div>
                      <div className="cell-main mono" style={{ fontSize: 12.5 }}>{flag.key}</div>
                      <div className="cell-sub">{formatRelativeTime(flag.updated_at)}</div>
                    </div>
                  </div>
                </td>
                <td style={{ maxWidth: 460, lineHeight: 1.5 }}>
                  {flag.description || FLAG_EFFECT[flag.key] || "Custom platform feature flag."}
                  {FLAG_EFFECT[flag.key] && flag.description && flag.description !== FLAG_EFFECT[flag.key] && <div className="cell-sub" style={{ marginTop: 4 }}>{FLAG_EFFECT[flag.key]}</div>}
                </td>
                <td style={{ whiteSpace: "nowrap" }}>{formatRelativeTime(flag.updated_at)}</td>
                <td>
                  <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10 }}>
                    <span className={`badge ${flag.enabled ? "success" : ""}`}>{flag.enabled ? "On" : "Off"}</span>
                    <button
                      type="button"
                      className={`switch ${flag.enabled ? "on" : ""}`}
                      aria-label={flag.enabled ? `Disable ${flag.key}` : `Enable ${flag.key}`}
                      aria-pressed={flag.enabled}
                      disabled={busy === `toggle:${flag.key}`}
                      onClick={() => putFlag(flag.key, !flag.enabled, undefined, `toggle:${flag.key}`, `“${flag.key}” is now ${flag.enabled ? "off" : "on"}. The change applies on the next request.`)}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="glass-card" style={{ maxWidth: 760 }}>
        <h3>Create a custom flag</h3>
        <p>New flags start switched off. Use them to stage rollouts and read them in code with <code>store.isFeatureEnabled(key, fallback)</code>.</p>
        <form onSubmit={addFlag} className="form-grid" style={{ marginTop: 16 }}>
          <div className="form-row">
            <div className="field">
              <label htmlFor="flag-key">Flag key</label>
              <input id="flag-key" className="input mono" value={group} onChange={(event) => setGroup(event.target.value)} placeholder="figma_sync" maxLength={40} />
            </div>
            <div className="field">
              <label htmlFor="flag-desc">Description</label>
              <input id="flag-desc" className="input" value={newDescription} onChange={(event) => setNewDescription(event.target.value)} placeholder="What this flag enables" maxLength={200} />
            </div>
          </div>
          <div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "add"}>
              {busy === "add" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Create flag
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
