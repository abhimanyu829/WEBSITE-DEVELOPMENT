import { AppError } from "@getlayers/shared";
import { createHttpSandboxAdapter } from "./http-adapter";
import type { SandboxAdapter, SandboxAdapterDeps } from "../types";

export const GVISOR_ENV_VAR_NAMES = { service_url: "GVISOR_SERVICE_URL", service_token: "GVISOR_SERVICE_TOKEN" } as const;

function validatedBaseUrl(deps: SandboxAdapterDeps): string {
  const raw = deps.env("GVISOR_SERVICE_URL");
  if (!raw) throw new AppError("PROVIDER_NOT_CONFIGURED", "GVISOR_SERVICE_URL is not configured.", 503, { adapterKey: "gvisor_self_hosted" });
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "GVISOR_SERVICE_URL is not a valid URL.", 503, { adapterKey: "gvisor_self_hosted" });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR", "GVISOR_SERVICE_URL must use http or https.", 400, { adapterKey: "gvisor_self_hosted" });
  }
  if (parsed.username || parsed.password) {
    throw new AppError("VALIDATION_ERROR", "GVISOR_SERVICE_URL must not contain embedded credentials.", 400, { adapterKey: "gvisor_self_hosted" });
  }
  return raw;
}

export function createGvisorSelfHostedAdapter(deps: SandboxAdapterDeps): SandboxAdapter {
  return createHttpSandboxAdapter(
    {
      key: "gvisor_self_hosted",
      displayName: "Self-hosted gVisor",
      kind: "self_hosted",
      envVarNames: { ...GVISOR_ENV_VAR_NAMES },
      requiredKeys: ["service_url", "service_token"],
      baseUrl: (d) => validatedBaseUrl(d),
      buildAuth: (d) => ({ authorization: `Bearer ${d.env("GVISOR_SERVICE_TOKEN") ?? ""}` }),
      healthPath: () => "/health",
      provisionPath: () => "/sandboxes",
      destroyPath: (id) => `/sandboxes/${id}`,
      filesPath: (id) => `/sandboxes/${id}/files`,
      commandPath: (id) => `/sandboxes/${id}/commands`,
      previewPath: (id, port) => `/sandboxes/${id}/preview?port=${port}`,
      snapshotPath: (id) => `/sandboxes/${id}/snapshots`,
      extraHeaders: (d) => ({ authorization: `Bearer ${d.env("GVISOR_SERVICE_TOKEN") ?? ""}` }),
      provisionBody: (opts) => ({
        ttlSeconds: opts.ttlSeconds,
        resources: opts.resources ?? {},
        metadata: { orgId: opts.orgId, projectId: opts.projectId },
      }),
    },
    deps,
  );
}
