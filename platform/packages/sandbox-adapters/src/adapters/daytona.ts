import { createHttpSandboxAdapter } from "./http-adapter";
import type { SandboxAdapter, SandboxAdapterDeps } from "../types";
import { asString } from "../types";

export const DAYTONA_ENV_VAR_NAMES = { api_key: "DAYTONA_API_KEY", target_region: "DAYTONA_TARGET_REGION" } as const;

export function createDaytonaAdapter(deps: SandboxAdapterDeps): SandboxAdapter {
  return createHttpSandboxAdapter(
    {
      key: "daytona",
      displayName: "Daytona",
      kind: "remote_vm",
      envVarNames: { ...DAYTONA_ENV_VAR_NAMES },
      requiredKeys: ["api_key", "target_region"],
      defaultBaseUrl: "https://app.daytona.io/api",
      baseUrl: (d) => asString(d.config.apiBase, "https://app.daytona.io/api"),
      buildAuth: (d) => ({
        authorization: `Bearer ${d.env("DAYTONA_API_KEY") ?? ""}`,
        "x-daytona-target-region": d.env("DAYTONA_TARGET_REGION") ?? "",
      }),
      healthPath: () => "/health",
      provisionPath: () => "/workspaces",
      destroyPath: (id) => `/workspaces/${id}`,
      filesPath: (id) => `/workspaces/${id}/files`,
      commandPath: (id) => `/workspaces/${id}/commands`,
      previewPath: (id, port) => `/workspaces/${id}/preview/${port}`,
      snapshotPath: (id) => `/workspaces/${id}/snapshots`,
      extraHeaders: (d) => ({
        authorization: `Bearer ${d.env("DAYTONA_API_KEY") ?? ""}`,
        "x-daytona-target-region": d.env("DAYTONA_TARGET_REGION") ?? "",
      }),
      provisionBody: (opts) => ({
        ttlSeconds: opts.ttlSeconds,
        resources: opts.resources ?? {},
        labels: { orgId: opts.orgId, projectId: opts.projectId },
      }),
    },
    deps,
  );
}
