import { randomUUID } from "node:crypto";
import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { env } from "@/lib/env";
import {
  PreviewSessionManager,
  RemotePreviewStreamProvider,
  resolveViewport,
  hashTicket,
  verifyPreviewTicketHash,
  isAllowedPreviewStreamContentType,
  type PreviewSessionRecord,
  type PreviewSessionStore,
  type PreviewInputEvent,
} from "@getlayers/preview-stream";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { assertSessionUsable, getEditorSessionForOrg } from "@/features/agent/sessions";
import { assertGlobalControlEnabled, assertRuntimeAccessAllowed, assertUsageLimit, auditSecurity } from "@/features/security/guard";
import { checkFeature } from "@/features/entitlements/engine";
import { logEvent } from "@/lib/logger";

function requirePreviewProvider(): RemotePreviewStreamProvider {
  const url = env.previewStreamProviderUrl;
  const token = env.previewStreamProviderToken;
  if (!url || !token) {
    throw new AppError("PREVIEW_NOT_CONFIGURED", "Preview streaming is not configured. Add PREVIEW_STREAM_PROVIDER_URL and PREVIEW_STREAM_PROVIDER_TOKEN to enable isolated remote-browser previews.", 503);
  }
  return new RemotePreviewStreamProvider(url, token);
}

class DbPreviewSessionStore implements PreviewSessionStore {
  constructor(private readonly orgId: string) {}
  private toRecord(row: Record<string, unknown>): PreviewSessionRecord {
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    return {
      id: String(row.id),
      editorSessionId: String(row.editor_session_id),
      projectId: String(row.project_id),
      streamUrl: String(row.stream_url),
      providerStreamUrl: String(meta.providerStreamUrl ?? ""),
      streamTokenHash: String(row.stream_token_hash),
      provider: String(row.provider),
      providerSessionId: String(row.provider_session_id ?? ""),
      browserState: String(row.browser_state) as PreviewSessionRecord["browserState"],
      viewport: { name: String(row.viewport ?? "desktop"), width: Number(row.width ?? 1440), height: Number(row.height ?? 900) },
      createdAt: String(row.created_at ?? ""),
      expiresAt: String(row.expires_at ?? ""),
      lastActivityAt: String(row.last_activity_at ?? ""),
      closedAt: row.closed_at ? String(row.closed_at) : null,
      failureReason: row.failure_reason ? String(row.failure_reason) : null,
    };
  }
  async insert(record: PreviewSessionRecord): Promise<void> {
    const store = getStore();
    const existing = await store.getOne<Record<string, unknown>>("preview_sessions", { id: record.id, org_id: this.orgId });
    const payload = {
      org_id: this.orgId,
      editor_session_id: record.editorSessionId,
      project_id: record.projectId,
      stream_url: record.streamUrl,
      stream_token_hash: record.streamTokenHash,
      provider: record.provider,
      provider_session_id: record.providerSessionId,
      browser_state: record.browserState,
      viewport: record.viewport.name,
      width: record.viewport.width,
      height: record.viewport.height,
      expires_at: record.expiresAt,
      last_activity_at: record.lastActivityAt,
      closed_at: record.closedAt,
      failure_reason: record.failureReason,
      metadata: { providerStreamUrl: record.providerStreamUrl },
    };
    if (existing) await store.updateRows("preview_sessions", { id: record.id, org_id: this.orgId }, payload);
    else await store.insertRow("preview_sessions", { id: record.id, ...payload });
  }
  async update(id: string, patch: Partial<PreviewSessionRecord>): Promise<void> {
    const rowPatch: Record<string, unknown> = {};
    if (patch.browserState !== undefined) rowPatch.browser_state = patch.browserState;
    if (patch.closedAt !== undefined) rowPatch.closed_at = patch.closedAt;
    if (patch.failureReason !== undefined) rowPatch.failure_reason = patch.failureReason;
    if (patch.lastActivityAt !== undefined) rowPatch.last_activity_at = patch.lastActivityAt;
    if (patch.expiresAt !== undefined) rowPatch.expires_at = patch.expiresAt;
    if (patch.viewport) {
      rowPatch.viewport = patch.viewport.name;
      rowPatch.width = patch.viewport.width;
      rowPatch.height = patch.viewport.height;
    }
    if (Object.keys(rowPatch).length > 0) await getStore().updateRows("preview_sessions", { id, org_id: this.orgId }, rowPatch);
  }
  async get(id: string): Promise<PreviewSessionRecord | null> {
    const row = await getStore().getOne<Record<string, unknown>>("preview_sessions", { id, org_id: this.orgId });
    return row ? this.toRecord(row) : null;
  }
}

function managerFor(orgId: string): PreviewSessionManager {
  return new PreviewSessionManager(requirePreviewProvider(), new DbPreviewSessionStore(orgId), { ttlSeconds: env.previewStreamTtlSeconds });
}

export async function createPreviewSession(input: { auth: AuthContext; editorSessionId: string; viewport?: string | null; width?: number | null; height?: number | null }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const { auth } = input;
  await assertRuntimeAccessAllowed(auth.orgId, auth.userId);
  await assertGlobalControlEnabled("new_editor_sessions", "Preview sessions are disabled by a platform admin.");
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.editor.preview", userId: auth.userId, operation: "preview:create" });
  const session = await assertSessionUsable(auth.orgId, input.editorSessionId);
  if (!auth.isPlatformAdmin && String(session.user_id) !== auth.userId) throw new AppError("FORBIDDEN", "You can only preview your own editor session.", 403);
  const activePreviews = await getStore().list<Record<string, unknown>>("preview_sessions", { org_id: auth.orgId }, { limit: 100 });
  const activePreviewCount = activePreviews.filter((row) => !row.closed_at && ["starting", "running", "idle"].includes(String(row.browser_state))).length;
  await assertUsageLimit({ resource: "preview_sessions_per_org", current: activePreviewCount, orgId: auth.orgId });
  const project = await getStore().getProjectForOrg(String(session.project_id), auth.orgId);
  if (!project) throw new AppError("NOT_FOUND", "Project not found.", 404);
  const provider = requirePreviewProvider();
  const id = randomUUID();
  const store = new DbPreviewSessionStore(auth.orgId);
  const manager = new PreviewSessionManager(provider, store, { ttlSeconds: env.previewStreamTtlSeconds });
  const viewport = resolveViewport({ viewport: input.viewport ?? null, width: input.width ?? null, height: input.height ?? null });
  const created = await manager.create({ id, editorSessionId: input.editorSessionId, projectId: String(project.id), viewport: viewport.name, width: viewport.width, height: viewport.height, publicBasePath: `/api/editor/preview/stream/${id}` });
  await getStore().insertRow("preview_stream_events", { org_id: auth.orgId, preview_session_id: id, event_type: "session_created", detail: { editorSessionId: input.editorSessionId, viewport: viewport.name } });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "editor.preview.created", targetType: "preview_session", targetId: id, metadata: { projectId: project.id, viewport: viewport.name } });
  return {
    id,
    editorSessionId: input.editorSessionId,
    projectId: project.id,
    streamUrl: created.session.streamUrl,
    browserState: created.session.browserState,
    viewport: created.session.viewport,
    expiresAt: created.session.expiresAt,
    provider: created.session.provider,
  };
}

export async function getPreviewSession(input: { auth: AuthContext; previewId: string; editorSessionId?: string | null }): Promise<Record<string, unknown>> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("preview_sessions", { id: input.previewId, org_id: input.auth.orgId });
  if (!row) throw new AppError("NOT_FOUND", "Preview session not found.", 404);
  if (input.editorSessionId && String(row.editor_session_id) !== input.editorSessionId) throw new AppError("FORBIDDEN", "Preview session does not belong to this editor session.", 403);
  const editor = await getEditorSessionForOrg(input.auth.orgId, String(row.editor_session_id));
  if (!input.auth.isPlatformAdmin && String(editor.row.user_id ?? "") !== input.auth.userId) {
    throw new AppError("NOT_FOUND", "Preview session not found.", 404);
  }
  const expired = row.expires_at && Date.parse(String(row.expires_at)) <= Date.now() && !row.closed_at;
  if (expired) {
    await store.updateRows("preview_sessions", { id: input.previewId }, { browser_state: "closed", closed_at: new Date().toISOString() });
    return { id: input.previewId, browserState: "closed", expired: true, failureReason: null, viewport: { name: String(row.viewport), width: Number(row.width), height: Number(row.height) }, expiresAt: String(row.expires_at) };
  }
  return {
    id: String(row.id),
    editorSessionId: String(row.editor_session_id),
    projectId: String(row.project_id),
    browserState: String(row.browser_state),
    viewport: { name: String(row.viewport), width: Number(row.width), height: Number(row.height) },
    expiresAt: String(row.expires_at),
    lastActivityAt: String(row.last_activity_at),
    closedAt: row.closed_at ? String(row.closed_at) : null,
    failureReason: row.failure_reason ? String(row.failure_reason) : null,
    provider: String(row.provider),
  };
}

export async function listPreviewSessions(auth: AuthContext, editorSessionId?: string | null): Promise<Array<Record<string, unknown>>> {
  const filter: Record<string, unknown> = { org_id: auth.orgId };
  if (editorSessionId) filter.editor_session_id = editorSessionId;
  const rows = await getStore().list<Record<string, unknown>>("preview_sessions", filter, { orderBy: "created_at", ascending: false, limit: 50 });
  const visible: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    if (!auth.isPlatformAdmin) {
      const editor = await getEditorSessionForOrg(auth.orgId, String(row.editor_session_id));
      if (String(editor.row.user_id ?? "") !== auth.userId) continue;
    }
    visible.push(row);
  }
  return visible.map((row) => ({
    id: String(row.id),
    editorSessionId: String(row.editor_session_id),
    projectId: String(row.project_id),
    browserState: String(row.browser_state),
    viewport: { name: String(row.viewport), width: Number(row.width), height: Number(row.height) },
    expiresAt: String(row.expires_at),
    lastActivityAt: String(row.last_activity_at),
    closedAt: row.closed_at ? String(row.closed_at) : null,
    failureReason: row.failure_reason ? String(row.failure_reason) : null,
  }));
}

async function ownedPreview(auth: AuthContext, previewId: string): Promise<Record<string, unknown>> {
  const row = await getStore().getOne<Record<string, unknown>>("preview_sessions", { id: previewId, org_id: auth.orgId });
  if (!row) throw new AppError("NOT_FOUND", "Preview session not found.", 404);
  if (row.closed_at) throw new AppError("SESSION_TERMINATED", "Preview session is closed.", 410);
  if (Date.parse(String(row.expires_at ?? 0)) <= Date.now()) throw new AppError("SESSION_TERMINATED", "Preview session expired. Start a new preview session.", 410);
  const editor = await getEditorSessionForOrg(auth.orgId, String(row.editor_session_id));
  if (!auth.isPlatformAdmin && String(editor.row.user_id ?? "") !== auth.userId) {
    throw new AppError("NOT_FOUND", "Preview session not found.", 404);
  }
  const status = String(editor.row.status);
  if (status === "TERMINATED" || status === "TERMINATING" || status === "EXPIRED" || status === "FAILED") throw new AppError("SESSION_TERMINATED", "The editor session has ended.", 410);
  return row;
}

export async function refreshPreviewSession(input: { auth: AuthContext; previewId: string }): Promise<Record<string, unknown>> {
  await ownedPreview(input.auth, input.previewId);
  const manager = managerFor(input.auth.orgId);
  const session = await manager.getForProject(input.previewId, await projectIdForPreview(input.auth.orgId, input.previewId));
  await manager.refresh(session.id, session.projectId);
  await getStore().insertRow("preview_stream_events", { org_id: input.auth.orgId, preview_session_id: input.previewId, event_type: "refreshed", detail: {} });
  return { id: input.previewId, browserState: "running", refreshed: true };
}

async function projectIdForPreview(orgId: string, previewId: string): Promise<string> {
  const row = await getStore().getOne<Record<string, unknown>>("preview_sessions", { id: previewId, org_id: orgId });
  if (!row) throw new AppError("NOT_FOUND", "Preview session not found.", 404);
  return String(row.project_id);
}

export async function resizePreviewSession(input: { auth: AuthContext; previewId: string; viewport?: string | null; width?: number | null; height?: number | null }): Promise<Record<string, unknown>> {
  const row = await ownedPreview(input.auth, input.previewId);
  const manager = managerFor(input.auth.orgId);
  const session = await manager.resize(input.previewId, String(row.project_id), { viewport: input.viewport ?? null, width: input.width ?? null, height: input.height ?? null });
  await getStore().insertRow("preview_stream_events", { org_id: input.auth.orgId, preview_session_id: input.previewId, event_type: "viewport_changed", detail: { viewport: session.viewport.name } });
  return { id: input.previewId, viewport: session.viewport, browserState: session.browserState };
}

export async function inputPreviewSession(input: { auth: AuthContext; previewId: string; event: unknown }): Promise<{ accepted: true }> {
  const row = await ownedPreview(input.auth, input.previewId);
  const manager = managerFor(input.auth.orgId);
  await manager.relayInput(input.previewId, String(row.project_id), input.event);
  return { accepted: true };
}

export async function closePreviewSession(input: { auth: AuthContext; previewId: string }): Promise<{ closed: true }> {
  const row = await getStore().getOne<Record<string, unknown>>("preview_sessions", { id: input.previewId, org_id: input.auth.orgId });
  if (!row) throw new AppError("NOT_FOUND", "Preview session not found.", 404);
  const editor = await getEditorSessionForOrg(input.auth.orgId, String(row.editor_session_id));
  if (!input.auth.isPlatformAdmin && String(editor.row.user_id ?? "") !== input.auth.userId) {
    throw new AppError("NOT_FOUND", "Preview session not found.", 404);
  }
  try {
    const manager = managerFor(input.auth.orgId);
    await manager.close(input.previewId);
  } catch {
    await getStore().updateRows("preview_sessions", { id: input.previewId, org_id: input.auth.orgId }, { browser_state: "closed", closed_at: new Date().toISOString() });
  }
  await getStore().insertRow("preview_stream_events", { org_id: input.auth.orgId, preview_session_id: input.previewId, event_type: "closed", detail: {} });
  return { closed: true };
}

/**
 * Stream proxy: validates the session-bound ticket and pipes opaque frames from the remote
 * browser provider. The project's HTML/JS/CSS is never proxied to the user's browser.
 */
export async function fetchPreviewStream(input: { auth: AuthContext; previewId: string; ticket: string | null }): Promise<Response> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("preview_sessions", { id: input.previewId, org_id: input.auth.orgId }, { limit: 1 });
  const row = rows[0];
  if (!row) throw new AppError("NOT_FOUND", "Preview session not found.", 404);
  if (!input.ticket) throw new AppError("UNAUTHENTICATED", "Preview stream ticket is required.", 401);
  if (!verifyPreviewTicketHash(input.ticket, String(row.stream_token_hash))) throw new AppError("FORBIDDEN", "Preview stream ticket is invalid.", 403);
  if (row.closed_at) throw new AppError("SESSION_TERMINATED", "Preview session is closed.", 410);
  if (Date.parse(String(row.expires_at ?? 0)) <= Date.now()) throw new AppError("SESSION_TERMINATED", "Preview session expired.", 410);
  if (row.project_id !== undefined) {
    const editor = await getEditorSessionForOrg(input.auth.orgId, String(row.editor_session_id));
    if (!input.auth.isPlatformAdmin && String(editor.row.user_id ?? "") !== input.auth.userId) {
      throw new AppError("NOT_FOUND", "Preview session not found.", 404);
    }
    const status = String(editor.row.status);
    if (status === "TERMINATED" || status === "TERMINATING" || status === "EXPIRED" || status === "FAILED") throw new AppError("SESSION_TERMINATED", "The editor session has ended.", 410);
  }
  const provider = requirePreviewProvider();
  const token = env.previewStreamProviderToken;
  if (!token) throw new AppError("PREVIEW_NOT_CONFIGURED", "Preview provider token is missing.", 503);
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  const providerStreamUrl = String(meta.providerStreamUrl ?? "");
  if (!providerStreamUrl) throw new AppError("PROVIDER_ERROR", "Preview stream URL is unavailable.", 502);
  let providerOrigin: string;
  let allowedOrigin: string;
  try {
    providerOrigin = new URL(providerStreamUrl).origin;
    allowedOrigin = new URL(env.previewStreamProviderUrl ?? "").origin;
  } catch {
    throw new AppError("OUTPUT_BLOCKED", "Preview stream provider URL is invalid.", 502);
  }
  if (!allowedOrigin || providerOrigin !== allowedOrigin) {
    throw new AppError("OUTPUT_BLOCKED", "Preview stream URL origin is not allowed.", 502);
  }
  let upstream: Response;
  try {
    upstream = await fetch(providerStreamUrl, { headers: { Authorization: `Bearer ${token}`, Accept: "multipart/x-mixed-replace, video/webm, application/octet-stream" }, redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch {
    await store.updateRows("preview_sessions", { id: input.previewId }, { browser_state: "failed", failure_reason: "Preview stream provider unreachable." });
    throw new AppError("PROVIDER_ERROR", "Preview stream provider is unreachable.", 502);
  }
  if (!upstream.ok || !upstream.body) {
    await store.updateRows("preview_sessions", { id: input.previewId }, { browser_state: "failed", failure_reason: `Preview stream provider returned HTTP ${upstream.status}.` });
    throw new AppError("PROVIDER_ERROR", `Preview stream provider returned HTTP ${upstream.status}.`, 502);
  }
  const upstreamType = (upstream.headers.get("content-type") ?? "multipart/x-mixed-replace; boundary=frame").toLowerCase();
  if (!isAllowedPreviewStreamContentType(upstreamType)) {
    await upstream.body.cancel().catch(() => undefined);
    await store.updateRows("preview_sessions", { id: input.previewId }, { browser_state: "failed", failure_reason: "Preview stream provider returned a non-stream content type." });
    throw new AppError("OUTPUT_BLOCKED", "Preview stream provider returned a content type that is not an allowed opaque media stream.", 502);
  }
  await store.updateRows("preview_sessions", { id: input.previewId }, { last_activity_at: new Date().toISOString() });
  logEvent("info", "editor.preview.stream_proxied", { previewId: input.previewId, provider: provider.name });
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": upstreamType,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; media-src 'self'",
      "X-Preview-Provider": provider.name,
    },
  });
}

/** Used by session termination to close previews even if the stream provider is unavailable. */
export async function closePreviewsForEditorSession(orgId: string, editorSessionId: string): Promise<number> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("preview_sessions", { org_id: orgId, editor_session_id: editorSessionId }, { limit: 50 });
  let closed = 0;
  for (const row of rows) {
    if (row.closed_at) continue;
    try {
      const manager = managerFor(orgId);
      await manager.close(String(row.id));
    } catch {
      await store.updateRows("preview_sessions", { id: row.id }, { browser_state: "closed", closed_at: new Date().toISOString() });
    }
    await store.insertRow("preview_stream_events", { org_id: orgId, preview_session_id: row.id, event_type: "closed", detail: { reason: "editor session ended" } });
    closed += 1;
  }
  return closed;
}

export async function cleanupExpiredPreviewSessions(): Promise<{ closed: number }> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("preview_sessions", {}, { limit: 500 });
  const now = Date.now();
  let closed = 0;
  for (const row of rows) {
    if (row.closed_at) continue;
    const expires = Date.parse(String(row.expires_at ?? 0));
    const last = Date.parse(String(row.last_activity_at ?? row.created_at ?? 0));
    if ((Number.isFinite(expires) && expires <= now) || (Number.isFinite(last) && now - last > env.previewStreamTtlSeconds * 1000)) {
      await store.updateRows("preview_sessions", { id: row.id }, { browser_state: "closed", closed_at: new Date().toISOString() });
      await store.insertRow("preview_stream_events", { org_id: String(row.org_id), preview_session_id: row.id, event_type: "expired_cleanup", detail: {} });
      closed += 1;
    }
  }
  return { closed };
}

export type { PreviewInputEvent };
