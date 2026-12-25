import Link from "next/link";
import type { StudioSectionData } from "@/features/studio/sections";

export function StudioSectionView({ projectId, data }: { projectId: string; data: StudioSectionData }) {
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="glass-card">
        <h3 style={{ marginTop: 0 }}>{data.title}</h3>
        <p className="muted" style={{ marginTop: 6 }}>{data.description}</p>
        <Link href={`/studio/editor/${projectId}`} className="btn btn-ghost btn-sm">Back to workspace</Link>
      </div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 520 }}>
            <thead><tr><th>Item</th><th>Details</th><th>Type</th></tr></thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={`${item.badge ?? "item"}:${item.label}`}>
                  <td className="mono" style={{ fontSize: 12 }}>{item.label}</td>
                  <td>{item.detail}</td>
                  <td><span className="badge">{item.badge ?? "info"}</span></td>
                </tr>
              ))}
              {data.items.length === 0 && <tr><td colSpan={3} className="muted">Nothing detected yet.</td></tr>}
            </tbody>
          </table>
        </div>
        {data.notes.length > 0 && (
          <ul className="muted" style={{ margin: "12px 0 0", paddingLeft: 18, fontSize: 12 }}>
            {data.notes.map((note) => <li key={note}>{note}</li>)}
          </ul>
        )}
      </section>
    </div>
  );
}
