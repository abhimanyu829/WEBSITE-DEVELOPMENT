import { AppError, slugify } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";

export interface DeployFile {
  path: string;
  content: string;
}

export interface DeployInput {
  projectId: string;
  projectSlug: string;
  files: DeployFile[];
  deploymentId: string;
}

export interface DeployResult {
  provider: string;
  providerDeploymentId: string | null;
  url: string;
  logs: string;
}

export interface DeploymentProvider {
  readonly name: string;
  isConfigured(): boolean;
  deploy(input: DeployInput): Promise<DeployResult>;
  getStatus(providerDeploymentId: string): Promise<{ status: "queued" | "building" | "ready" | "failed"; detail: string }>;
  delete?(providerDeploymentId: string): Promise<void>;
}

export class LocalHostingProvider implements DeploymentProvider {
  readonly name = "local";
  isConfigured(): boolean {
    return true;
  }
  async deploy(input: DeployInput): Promise<DeployResult> {
    const base = (readEnv("NEXT_PUBLIC_APP_URL") ?? "http://localhost:3000").replace(/\/$/, "");
    return {
      provider: this.name,
      providerDeploymentId: null,
      url: `${base}/sites/${input.projectId}`,
      logs: `[deploy] immutable snapshot captured (${input.files.length} file(s))\n[deploy] provider: local hosting (CSP-sandboxed origin)\n[deploy] ready at ${base}/sites/${input.projectId}`,
    };
  }
  async getStatus(): Promise<{ status: "ready"; detail: string }> {
    return { status: "ready", detail: "Local deployment is immediately available." };
  }
}

function vercelToken(): string | null {
  const token = readEnv("VERCEL_TOKEN");
  return token && token.length > 8 ? token : null;
}

function vercelTeamQuery(): string {
  const team = readEnv("VERCEL_TEAM_ID");
  return team ? `?teamId=${encodeURIComponent(team)}` : "";
}

/**
 * Vercel static deployment adapter using the inline-files deployment API.
 * Set VERCEL_TOKEN (and optionally VERCEL_TEAM_ID) to enable it. The admin
 * chooses the provider per deployment; local hosting remains the fallback.
 */
export class VercelProvider implements DeploymentProvider {
  readonly name = "vercel";
  isConfigured(): boolean {
    return vercelToken() !== null;
  }
  async deploy(input: DeployInput): Promise<DeployResult> {
    const token = vercelToken();
    if (!token) throw new AppError("PROVIDER_NOT_CONFIGURED", "VERCEL_TOKEN is not configured.", 503);
    const teamQuery = vercelTeamQuery();
    const name = slugify(`gl-${input.projectSlug}-${input.deploymentId.slice(0, 6)}`);
    const body = {
      name,
      target: "production",
      files: input.files.map((file) => ({
        file: file.path,
        data: file.content,
        encoding: "utf-8",
      })),
      projectSettings: { framework: null },
    };
    let response: Response;
    try {
      response = await fetch(`https://api.vercel.com/v13/deployments${teamQuery}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new AppError("PROVIDER_ERROR", "Could not reach Vercel. Check the network and try again.", 502, error instanceof Error ? error.message : undefined);
    }
    const data = (await response.json().catch(() => ({}))) as { id?: string; url?: string; error?: { message?: string }; readyState?: string };
    if (!response.ok || !data.id || !data.url) {
      throw new AppError("PROVIDER_ERROR", `Vercel deployment failed: ${data.error?.message ?? `HTTP ${response.status}`}`, 502);
    }
    return {
      provider: this.name,
      providerDeploymentId: data.id,
      url: `https://${data.url}`,
      logs: `[deploy] uploaded ${input.files.length} file(s) to Vercel\n[deploy] deployment ${data.id} · state ${data.readyState ?? "QUEUED"}\n[deploy] https://${data.url}`,
    };
  }
  async getStatus(providerDeploymentId: string): Promise<{ status: "queued" | "building" | "ready" | "failed"; detail: string }> {
    const token = vercelToken();
    if (!token) throw new AppError("PROVIDER_NOT_CONFIGURED", "VERCEL_TOKEN is not configured.", 503);
    const teamQuery = vercelTeamQuery();
    const response = await fetch(`https://api.vercel.com/v13/deployments/${encodeURIComponent(providerDeploymentId)}${teamQuery}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await response.json().catch(() => ({}))) as { readyState?: string; error?: { message?: string } };
    const state = data.readyState ?? "QUEUED";
    if (state === "READY") return { status: "ready", detail: "Deployment is live." };
    if (state === "ERROR" || state === "CANCELED") return { status: "failed", detail: data.error?.message ?? "Vercel build failed." };
    if (state === "BUILDING") return { status: "building", detail: "Vercel is building the deployment." };
    return { status: "queued", detail: `Vercel state: ${state}` };
  }
}

export function getDeploymentProvider(name?: string | null): DeploymentProvider {
  const local = new LocalHostingProvider();
  if (name === "vercel") {
    const vercel = new VercelProvider();
    if (!vercel.isConfigured()) {
      throw new AppError("PROVIDER_NOT_CONFIGURED", "Vercel is selected but VERCEL_TOKEN is not configured. Use local hosting or add the token.", 503);
    }
    return vercel;
  }
  return local;
}

export function listDeploymentProviders(): Array<{ name: string; configured: boolean; label: string }> {
  const vercel = new VercelProvider();
  return [
    { name: "local", configured: true, label: "GetLayers Hosting (CSP-sandboxed)" },
    { name: "vercel", configured: vercel.isConfigured(), label: "Vercel (static deployment API)" },
  ];
}
