import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Analytics" };

export default async function AdminAnalyticsPage() {
  await requirePlatformAdminPage();
  const store = getStore();
  const [templates, models, feedback, stats, tickets] = await Promise.all([
    store.getTemplateAnalytics(),
    store.getModelQualityStats(),
    store.listGenerationFeedback(undefined, 200),
    store.getPlatformStats(),
    store.listSupportTickets(undefined, 200),
  ]);
  const good = feedback.filter((item) => item.rating === "good").length;
  const bad = feedback.filter((item) => item.rating === "bad").length;
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Analytics & feedback</h1>
          <p>Template usage, model quality and cost comparisons, and user feedback collected after AI edits. Use this data to tune allowed plans, token budgets, and template quality.</p>
        </div>
      </div>
      <div className="admin-stats">
        <div className="kpi"><span>AI runs</span><b>{stats.runs}</b><small>{stats.failedRuns} failed · {stats.tokensInput.toLocaleString("en-IN")} in / {stats.tokensOutput.toLocaleString("en-IN")} out tokens</small></div>
        <div className="kpi"><span>Estimated model cost</span><b>₹{stats.cost.toFixed(2)}</b><small>From per-run token price configuration</small></div>
        <div className="kpi"><span>Generation feedback</span><b>{feedback.length}</b><small>{good} good · {bad} bad</small></div>
        <div className="kpi"><span>Support tickets</span><b>{tickets.length}</b><small>{tickets.filter((ticket) => ticket.status === "open").length} open</small></div>
      </div>
      <section className="glass-card" style={{ marginBottom: 18 }}>
        <h3>Model cost & quality comparison</h3>
        <div className="table-wrap" style={{ border: 0, marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 860 }}>
            <thead>
              <tr><th>Model</th><th>Runs</th><th>Failed</th><th>Tokens in / out</th><th>Cost (₹)</th><th>Good / Bad</th><th>Retry rate</th></tr>
            </thead>
            <tbody>
              {models.map((model) => (
                <tr key={model.modelId}>
                  <td><div className="cell-main">{model.displayName}</div><div className="cell-sub">{model.provider}</div></td>
                  <td>{model.runs}</td>
                  <td>{model.failedRuns}</td>
                  <td>{model.tokensInput.toLocaleString("en-IN")} / {model.tokensOutput.toLocaleString("en-IN")}</td>
                  <td>{model.costEstimate.toFixed(4)}</td>
                  <td><span className="badge success">{model.good}</span> <span className="badge danger">{model.bad}</span></td>
                  <td>{model.runs > 0 ? `${Math.round((model.failedRuns / model.runs) * 100)}%` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="glass-card">
        <h3>Template usage analytics</h3>
        <div className="table-wrap" style={{ border: 0, marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead>
              <tr><th>Template</th><th>Forks</th><th>Ready deployments</th><th>AI runs</th><th>Avg edit rounds</th><th>Deploy conversion</th></tr>
            </thead>
            <tbody>
              {templates.map((template) => (
                <tr key={template.templateId}>
                  <td><div className="cell-main">{template.title}</div><div className="cell-sub mono">/{template.slug}</div></td>
                  <td>{template.forks}</td>
                  <td>{template.deployments}</td>
                  <td>{template.runs}</td>
                  <td>{template.avgEditRounds}</td>
                  <td>{template.forks > 0 ? `${Math.round((template.deployments / template.forks) * 100)}%` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
