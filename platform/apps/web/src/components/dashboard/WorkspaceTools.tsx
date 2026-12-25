"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, FolderKanban, Loader2, Plus, Save, Trash2, UserCog } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface ProjectOption {
  id: string;
  name: string;
}

interface WidgetRow {
  widgetId: string;
  title: string;
  size: string;
  position: number;
  visible: boolean;
}

export function WorkspaceTools({
  initialFolders,
  initialWidgets,
  projects,
  initialMembers,
  initialRoles,
  canManage,
}: {
  initialFolders: Array<Record<string, unknown>>;
  initialWidgets: Array<Record<string, unknown>>;
  projects: ProjectOption[];
  initialMembers: Array<Record<string, unknown>>;
  initialRoles: Array<Record<string, unknown>>;
  canManage: boolean;
}) {
  const router = useRouter();
  const [folders, setFolders] = useState(initialFolders);
  const [widgets, setWidgets] = useState<WidgetRow[]>(
    initialWidgets.map((row) => ({
      widgetId: String(row.widgetId),
      title: String(row.title),
      size: String(row.size ?? "md"),
      position: Number(row.position ?? 0),
      visible: Boolean(row.visible),
    })),
  );
  const [members, setMembers] = useState(initialMembers);
  const [roles, setRoles] = useState(initialRoles);
  const [folderName, setFolderName] = useState("");
  const [movingProjectId, setMovingProjectId] = useState(projects[0]?.id ?? "");
  const [moveFolderId, setMoveFolderId] = useState("");
  const [memberUserId, setMemberUserId] = useState("");
  const [memberRole, setMemberRole] = useState(String(initialRoles[0]?.key ?? "member"));
  const [roleKey, setRoleKey] = useState("");
  const [roleName, setRoleName] = useState("");
  const [rolePermissions, setRolePermissions] = useState("projects:read, projects:write");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(key: string, fn: () => Promise<boolean>, success: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    const ok = await fn();
    if (ok) setNotice(success);
    setBusy(null);
  }

  async function createFolder(event: React.FormEvent) {
    event.preventDefault();
    await run("folder-create", async () => {
      const result = await apiRequest("/api/folders", { method: "POST", body: { name: folderName.trim() } });
      if (!result.ok) {
        setError(result.error ?? "Could not create the folder.");
        return false;
      }
      setFolderName("");
      router.refresh();
      return true;
    }, "Folder created.");
  }

  async function renameFolder(id: string) {
    const next = window.prompt("New folder name");
    if (!next || !next.trim()) return;
    await run(`folder-rename:${id}`, async () => {
      const result = await apiRequest(`/api/folders/${id}`, { method: "PATCH", body: { name: next.trim() } });
      if (!result.ok) {
        setError(result.error ?? "Could not rename the folder.");
        return false;
      }
      setFolders((prev) => prev.map((row) => (String(row.id) === id ? { ...row, name: next.trim() } : row)));
      return true;
    }, "Folder renamed.");
  }

  async function deleteFolder(id: string) {
    if (!window.confirm("Delete this folder? Projects inside it are not deleted; they become unfiled.")) return;
    await run(`folder-delete:${id}`, async () => {
      const result = await apiRequest(`/api/folders/${id}`, { method: "DELETE" });
      if (!result.ok) {
        setError(result.error ?? "Could not delete the folder.");
        return false;
      }
      setFolders((prev) => prev.filter((row) => String(row.id) !== id));
      router.refresh();
      return true;
    }, "Folder deleted.");
  }

  async function moveProject(event: React.FormEvent) {
    event.preventDefault();
    await run("move", async () => {
      const result = await apiRequest("/api/folders/move", { method: "POST", body: { projectId: movingProjectId, folderId: moveFolderId || null } });
      if (!result.ok) {
        setError(result.error ?? "Could not move the project.");
        return false;
      }
      router.refresh();
      return true;
    }, "Project moved.");
  }

  function reorder(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= widgets.length) return;
    const next = [...widgets];
    const item = next[index];
    const other = next[target];
    if (!item || !other) return;
    next[index] = other;
    next[target] = item;
    setWidgets(next.map((row, position) => ({ ...row, position })));
  }

  async function saveWidgets() {
    await run("widgets", async () => {
      const result = await apiRequest("/api/dashboard/widgets", {
        method: "PUT",
        body: { widgets: widgets.map((row, position) => ({ widgetId: row.widgetId, position, visible: row.visible, size: row.size })) },
      });
      if (!result.ok) {
        setError(result.error ?? "Could not save widget preferences.");
        return false;
      }
      router.refresh();
      return true;
    }, "Dashboard layout saved.");
  }

  async function saveMember(event: React.FormEvent) {
    event.preventDefault();
    await run("member", async () => {
      const result = await apiRequest("/api/workspace/members", { method: "POST", body: { userId: memberUserId.trim(), role: memberRole } });
      if (!result.ok) {
        setError(result.error ?? "Could not update the workspace member.");
        return false;
      }
      setMemberUserId("");
      router.refresh();
      return true;
    }, "Workspace member saved.");
  }

  async function createRole(event: React.FormEvent) {
    event.preventDefault();
    await run("role", async () => {
      const permissions = rolePermissions.split(",").map((value) => value.trim()).filter(Boolean);
      const result = await apiRequest("/api/workspace/roles", { method: "POST", body: { key: roleKey.trim(), name: roleName.trim(), permissions } });
      if (!result.ok) {
        setError(result.error ?? "Could not create the role.");
        return false;
      }
      setRoleKey("");
      setRoleName("");
      router.refresh();
      return true;
    }, "Workspace role created.");
  }

  return (
    <div style={{ display: "grid", gap: 22, marginTop: 24 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3><FolderKanban size={15} style={{ verticalAlign: "-2px" }} /> Project folders</h3>
          <p>Organize projects into folders. Moving a project updates the folder membership in one server call.</p>
          {folders.length === 0 ? (
            <p className="muted">No folders yet.</p>
          ) : (
            <div style={{ marginTop: 12 }}>
              {folders.map((folder) => {
                const id = String(folder.id);
                const list = Array.isArray(folder.projects) ? (folder.projects as Array<Record<string, unknown>>) : [];
                return (
                  <div key={id} className="list-row">
                    <div>
                      <div className="primary">{text(folder.name)}</div>
                      <div className="secondary">{list.length === 0 ? "No projects" : list.map((item) => text(item.name)).join(", ")}</div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `folder-rename:${id}`} onClick={() => renameFolder(id)}>Rename</button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `folder-delete:${id}`} onClick={() => deleteFolder(id)}><Trash2 size={13} /></button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <form onSubmit={createFolder} className="form-row" style={{ marginTop: 14, alignItems: "end" }}>
            <div className="field" style={{ flex: 1 }}>
              <label htmlFor="folder-name">New folder</label>
              <input id="folder-name" className="input" value={folderName} onChange={(event) => setFolderName(event.target.value)} placeholder="Landing pages" maxLength={80} />
            </div>
            <button type="submit" className="btn btn-soft btn-sm" disabled={busy === "folder-create" || folderName.trim().length === 0}>
              {busy === "folder-create" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Create
            </button>
          </form>
          {projects.length > 0 && folders.length > 0 && (
            <form onSubmit={moveProject} className="form-row" style={{ marginTop: 14, alignItems: "end" }}>
              <div className="field">
                <label htmlFor="move-project">Project</label>
                <select id="move-project" className="select" value={movingProjectId} onChange={(event) => setMovingProjectId(event.target.value)}>
                  {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="move-folder">Folder</label>
                <select id="move-folder" className="select" value={moveFolderId} onChange={(event) => setMoveFolderId(event.target.value)}>
                  <option value="">Unfiled</option>
                  {folders.map((folder) => <option key={String(folder.id)} value={String(folder.id)}>{text(folder.name)}</option>)}
                </select>
              </div>
              <button type="submit" className="btn btn-ghost btn-sm" disabled={busy === "move"}>Move</button>
            </form>
          )}
        </section>

        <section className="glass-card">
          <h3>Dashboard widgets</h3>
          <p>Choose which widgets appear on your dashboard and in what order. Preferences are stored per user and workspace.</p>
          <div style={{ marginTop: 12 }}>
            {widgets.map((widget, index) => (
              <div key={widget.widgetId} className="list-row">
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <input
                    type="checkbox"
                    checked={widget.visible}
                    aria-label={`Show ${widget.title}`}
                    onChange={(event) => setWidgets((prev) => prev.map((row) => (row.widgetId === widget.widgetId ? { ...row, visible: event.target.checked } : row)))}
                  />
                  <div>
                    <div className="primary">{widget.title}</div>
                    <div className="secondary mono" style={{ fontSize: 11 }}>{widget.widgetId}</div>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <select
                    className="select"
                    style={{ width: 78, height: 32 }}
                    value={widget.size}
                    aria-label={`Size for ${widget.title}`}
                    onChange={(event) => setWidgets((prev) => prev.map((row) => (row.widgetId === widget.widgetId ? { ...row, size: event.target.value } : row)))}
                  >
                    <option value="sm">sm</option>
                    <option value="md">md</option>
                    <option value="lg">lg</option>
                  </select>
                  <button type="button" className="btn btn-ghost btn-icon btn-sm" disabled={index === 0} onClick={() => reorder(index, -1)} aria-label="Move up"><ArrowUp size={13} /></button>
                  <button type="button" className="btn btn-ghost btn-icon btn-sm" disabled={index === widgets.length - 1} onClick={() => reorder(index, 1)} aria-label="Move down"><ArrowDown size={13} /></button>
                </div>
              </div>
            ))}
          </div>
          <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: 14 }} disabled={busy === "widgets"} onClick={saveWidgets}>
            {busy === "widgets" ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save layout
          </button>
        </section>
      </div>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3><UserCog size={15} style={{ verticalAlign: "-2px" }} /> Workspace members</h3>
          <p>Workspace role assignments augment Clerk organization roles for in-app permissions.</p>
          {(members as Array<Record<string, unknown>>).length === 0 ? (
            <p className="muted">No workspace member records yet.</p>
          ) : (
            <div style={{ marginTop: 12 }}>
              {(members as Array<Record<string, unknown>>).map((member) => (
                <div key={String(member.id)} className="list-row">
                  <div>
                    <div className="primary">{text(member.displayName ?? member.email ?? member.user_id)}</div>
                    <div className="secondary mono" style={{ fontSize: 11 }}>{text(member.user_id)}</div>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <span className="badge info">{text(member.role)}</span>
                    <span className={`badge ${member.status === "active" ? "success" : "warn"}`}>{text(member.status)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          {canManage ? (
            <form onSubmit={saveMember} className="form-row" style={{ marginTop: 14, alignItems: "end" }}>
              <div className="field">
                <label htmlFor="member-user">User ID</label>
                <input id="member-user" className="input mono" value={memberUserId} onChange={(event) => setMemberUserId(event.target.value)} placeholder="user_..." />
              </div>
              <div className="field">
                <label htmlFor="member-role">Role</label>
                <select id="member-role" className="select" value={memberRole} onChange={(event) => setMemberRole(event.target.value)}>
                  {(roles as Array<Record<string, unknown>>).map((role) => (
                    <option key={String(role.key)} value={String(role.key)}>{text(role.name ?? role.key)}</option>
                  ))}
                </select>
              </div>
              <button type="submit" className="btn btn-soft btn-sm" disabled={busy === "member" || memberUserId.trim().length === 0}>Save</button>
            </form>
          ) : (
            <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>Only workspace admins can change member roles.</p>
          )}
        </section>

        <section className="glass-card">
          <h3>Workspace roles</h3>
          <div style={{ marginTop: 8 }}>
            {(roles as Array<Record<string, unknown>>).map((role) => (
              <div key={String(role.id ?? role.key)} className="list-row">
                <div>
                  <div className="primary">{text(role.name ?? role.key)} <span className="mono faint" style={{ fontSize: 11 }}>{text(role.key)}</span></div>
                  <div className="secondary">{Array.isArray(role.permissions) ? (role.permissions as unknown[]).map(String).join(", ") : "-"}</div>
                </div>
              </div>
            ))}
          </div>
          {canManage && (
            <form onSubmit={createRole} className="form-grid" style={{ marginTop: 14 }}>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="role-key">Role key</label>
                  <input id="role-key" className="input mono" value={roleKey} onChange={(event) => setRoleKey(event.target.value)} placeholder="editor" maxLength={32} />
                </div>
                <div className="field">
                  <label htmlFor="role-name">Display name</label>
                  <input id="role-name" className="input" value={roleName} onChange={(event) => setRoleName(event.target.value)} placeholder="Editor" maxLength={60} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="role-perms">Permissions (comma separated)</label>
                <input id="role-perms" className="input mono" value={rolePermissions} onChange={(event) => setRolePermissions(event.target.value)} />
              </div>
              <div>
                <button type="submit" className="btn btn-soft btn-sm" disabled={busy === "role" || roleKey.trim().length < 2}>Create role</button>
              </div>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
