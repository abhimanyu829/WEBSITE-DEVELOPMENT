import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { formatRelativeTime } from "@getlayers/ui";
import { getAuthContext } from "@/lib/auth";
import { ACTIVITY_TYPES, queryActivity } from "@/features/activity/activity";
import { getStore } from "@getlayers/db";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Activity" };

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ types?: string; projectId?: string; from?: string; to?: string }>;
}) {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const params = await searchParams;
  const selectedTypes = params.types?.split(",").map((value) => value.trim()).filter(Boolean) ?? [];
  const [events, projects] = await Promise.all([
    queryActivity(auth.orgId, {
      ...(selectedTypes.length > 0 ? { types: selectedTypes } : {}),
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(params.from ? { from: `${params.from}T00:00:00.000Z` } : {}),
      ...(params.to ? { to: `${params.to}T23:59:59.999Z` } : {}),
      limit: 200,
    }),
    getStore().listProjects(auth.orgId),
  ]);

  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Audit trail</span>
          <h1>Activity.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 640 }}>
            Every workspace event is written through one activity writer, scoped to your organization. Filter by type, project or date range.
          </p>
        </div>
      </div>

      <form method="GET" className="glass-card" style={{ marginBottom: 20 }}>
        <div className="form-row" style={{ alignItems: "end" }}>
          <div className="field">
            <label htmlFor="act-types">Event types (comma separated)</label>
            <input id="act-types" name="types" className="input mono" defaultValue={params.types ?? ""} list="activity-types" placeholder="credits_spent,deployment_completed" />
            <datalist id="activity-types">
              {ACTIVITY_TYPES.map((type) => <option key={type} value={type} />)}
            </datalist>
          </div>
          <div className="field">
            <label htmlFor="act-project">Project</label>
            <select id="act-project" name="projectId" className="select" defaultValue={params.projectId ?? ""}>
              <option value="">All projects</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="act-from">From</label>
            <input id="act-from" name="from" type="date" className="input" defaultValue={params.from ?? ""} />
          </div>
          <div className="field">
            <label htmlFor="act-to">To</label>
            <input id="act-to" name="to" type="date" className="input" defaultValue={params.to ?? ""} />
          </div>
          <button type="submit" className="btn btn-soft btn-sm">Filter</button>
        </div>
      </form>

      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead><tr><th>When</th><th>Event</th><th>Entity</th><th>Project</th><th>Details</th></tr></thead>
            <tbody>
              {events.map((event) => (
                <tr key={String(event.id)}>
                  <td style={{ whiteSpace: "nowrap" }}>{formatRelativeTime(String(event.created_at ?? ""))}</td>
                  <td><span className="badge info">{text(event.event_type)}</span></td>
                  <td>{text(event.entity_type, "-")} {event.entity_id ? <span className="mono faint" style={{ fontSize: 11 }}>{String(event.entity_id).slice(0, 10)}...</span> : null}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{event.project_id ? `${String(event.project_id).slice(0, 10)}...` : "-"}</td>
                  <td className="mono" style={{ fontSize: 11.5, maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={JSON.stringify(event.metadata ?? {})}>{JSON.stringify(event.metadata ?? {})}</td>
                </tr>
              ))}
              {events.length === 0 && <tr><td colSpan={5} className="muted">No activity events match these filters.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
