import { createHttpSandboxAdapter } from "./http-adapter";
import type { SandboxAdapter, SandboxAdapterDeps } from "../types";
import { asString } from "../types";

export const E2B_ENV_VAR_NAMES = { api_key: "E2B_API_KEY", team_id: "E2B_TEAM_ID" } as const;

export function createE2bAdapter(deps: SandboxAdapterDeps): SandboxAdapter {
  return createHttpSandboxAdapter(
    {
      key: "e2b",
      displayName: "E2B",
      kind: "remote_vm",
      envVarNames: { ...E2B_ENV_VAR_NAMES },
      requiredKeys: ["api_key", "team_id"],
      defaultBaseUrl: "https://api.e2b.dev",
      baseUrl: (d) => asString(d.config.apiBase, "https://api.e2b.dev"),
      buildAuth: (d) => ({
        "x-api-key": d.env("E2B_API_KEY") ?? "",
        "x-team-id": d.env("E2B_TEAM_ID") ?? "",
      }),
      healthPath: () => "/health",
      provisionPath: () => "/sandboxes",
      destroyPath: (id) => `/sandboxes/${id}`,
      filesPath: (id) => `/sandboxes/${id}/files`,
      commandPath: (id) => `/sandboxes/${id}/commands`,
      previewPath: (id, port) => `/sandboxes/${id}/preview/${port}`,
      snapshotPath: (id) => `/sandboxes/${id}/snapshots`,
      extraHeaders: (d) => ({
        "x-api-key": d.env("E2B_API_KEY") ?? "",
        "x-team-id": d.env("E2B_TEAM_ID") ?? "",
      }),
      provisionBody: (opts, d) => ({
        templateID: asString(d.config.template, "base"),
        timeout: opts.ttlSeconds,
        metadata: { orgId: opts.orgId, projectId: opts.projectId },
        resources: opts.resources ?? {},
      }),
    },
    deps,
  );
}
