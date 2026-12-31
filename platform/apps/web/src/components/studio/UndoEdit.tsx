"use client";
import { useState } from "react";

export function UndoEdit({ projectId, checkpointId, refresh }: { projectId: string; checkpointId: string; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function undo() {
    if (busy || !window.confirm("Undo this edit only? A new checkpoint will preserve the current version.")) return;
    setBusy(true);
    try {
      const response = await fetch("/api/studio/agent/undo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, checkpointId }) });
      const result = await response.json();
      if (!response.ok) return setNotice(result.error?.message ?? "Undo unavailable.");
      if (!result.data.synced) window.alert("Project restored. Engine sync incomplete; reload before editing.");
      setNotice("Undone");
      refresh();
    } catch { setNotice("Undo status unknown. Reload before retrying."); }
    finally { setBusy(false); }
  }
  return <span><button type="button" disabled={busy || notice === "Undone"} className="btn btn-ghost btn-sm" onClick={undo}>↶ Undo edit</button><span role="status">{notice}</span></span>;
}