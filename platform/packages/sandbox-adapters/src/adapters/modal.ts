import { createHttpSandboxAdapter } from "./http-adapter";
import type { SandboxAdapter, SandboxAdapterDeps } from "../types";
import { asString } from "../types";

export const MODAL_ENV_VAR_NAMES = { token_id: "MODAL_TOKEN_ID", token_secret: "MODAL_TOKEN_SECRET" } as const;

/**
 * Modal adapter. Production integrations use the Node -> HTTP -> Modal Python
 * runtime bridge (or Modal's HTTP API). Requests are signed with the token id
 * and secret from `.env`; the values are never persisted or logged.
 */
export function createModalAdapter(deps: SandboxAdapterDeps): SandboxAdapter {
  const appName = () => asString(deps.config.appName ?? deps.config.app_name, "abhibhideveloper-sandbox");
  const region = () => asString(deps.config.region, "us");
  return createHttpSandboxAdapter(
    {
      key: "modal",
      displayName: "Modal",
      kind: "remote_vm",
      envVarNames: { ...MODAL_ENV_VAR_NAMES },
      requiredKeys: ["token_id", "token_secret"],
      defaultBaseUrl: "https://api.modal.com/v1",
      baseUrl: (d) => asString(d.config.apiBase, "https://api.modal.com/v1"),
      buildAuth: (d) => ({
        "modal-token-id": d.env("MODAL_TOKEN_ID") ?? "",
        "modal-token-secret": d.env("MODAL_TOKEN_SECRET") ?? "",
      }),
      healthPath: () => `/apps?name=${encodeURIComponent(appName())}`,
      provisionPath: () => `/apps/${encodeURIComponent(appName())}/sandboxes`,
      destroyPath: (id) => `/sandboxes/${id}`,
      filesPath: (id) => `/sandboxes/${id}/files`,
      commandPath: (id) => `/sandboxes/${id}/commands`,
      previewPath: (id, port) => `/sandboxes/${id}/preview/${port}`,
      snapshotPath: (id) => `/sandboxes/${id}/snapshots`,
      extraHeaders: (d) => ({
        "modal-token-id": d.env("MODAL_TOKEN_ID") ?? "",
        "modal-token-secret": d.env("MODAL_TOKEN_SECRET") ?? "",
      }),
      provisionBody: (opts, d) => ({
        appName: asString(d.config.appName ?? d.config.app_name, "abhibhideveloper-sandbox"),
        region: asString(d.config.region, "us"),
        ttlSeconds: opts.ttlSeconds,
        resources: opts.resources ?? {},
        metadata: { orgId: opts.orgId, projectId: opts.projectId },
      }),
    },
    deps,
  );
}

export function modalSuggestedConfig(env: (key: string) => string | undefined): Record<string, unknown> {
  return {
    appName: env("MODAL_APP_NAME") ?? "abhibhideveloper-sandbox",
    region: env("MODAL_REGION") ?? "us",
  };
}
