import { AppError } from "@getlayers/shared";
import { rawEnv, readEnv } from "@getlayers/shared/env";
import { spawn, type ChildProcess } from "node:child_process";
import { hashTunnelToken, tunnelEnvPresence } from "./tunnel-manager";
import type { TunnelDaemonTransport } from "./types";

export type DaemonEnvLookup = (key: string) => string | undefined;

export interface DaemonConnectionResult {
  connected: boolean;
  tunnelId: string;
  tokenConfigured: boolean;
  detail?: Record<string, unknown>;
}

function requireEnvToken(name: string, envLookup: DaemonEnvLookup): string {
  const value = envLookup(name);
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", `${name} is not configured.`, 503, { code: "PROVIDER_NOT_CONFIGURED", envVar: name });
  }
  return value.trim();
}

/**
 * Connects/reconnects a cloudflared daemon using the token from `.env`
 * (CLOUDFLARE_TUNNEL_TOKEN_MAIN or _BACKUP). The token is passed only to the
 * injected daemon transport and never returned or persisted in plaintext.
 */
export async function connectTunnelDaemon(input: {
  tunnelId: string;
  tunnelName: string;
  primary?: boolean;
  envLookup?: DaemonEnvLookup;
  transport: TunnelDaemonTransport;
}): Promise<DaemonConnectionResult> {
  const env = input.envLookup ?? readEnv;
  const envVar = input.primary === false ? "CLOUDFLARE_TUNNEL_TOKEN_BACKUP" : "CLOUDFLARE_TUNNEL_TOKEN_MAIN";
  const token = requireEnvToken(envVar, env);
  hashTunnelToken(token);
  const result = await input.transport.reconnect({ tunnelId: input.tunnelId, tunnelName: input.tunnelName, tokenEnvVar: envVar });
  return {
    connected: result.connected === true,
    tunnelId: input.tunnelId,
    tokenConfigured: true,
    ...(result.detail ? { detail: result.detail } : {}),
  };
}

export async function checkTunnelDaemon(input: {
  tunnelId: string;
  tunnelName: string;
  transport: TunnelDaemonTransport;
}): Promise<{ ok: boolean; detail?: Record<string, unknown> }> {
  try {
    const result = await input.transport.health({ tunnelId: input.tunnelId, tunnelName: input.tunnelName });
    return { ok: result.ok === true, ...(result.detail ? { detail: result.detail } : {}) };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : "Tunnel daemon health check failed.";
    return { ok: false, detail: { error: message } };
  }
}

export function describeTunnelEnv(envLookup: DaemonEnvLookup = readEnv): Array<{ name: string; configured: boolean }> {
  return tunnelEnvPresence(envLookup);
}

export function assertTunnelTokenAvailable(envLookup: DaemonEnvLookup = readEnv): void {
  const presence = tunnelEnvPresence(envLookup);
  if (!presence.some((p) => p.configured)) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "No Cloudflare Tunnel token is configured in .env.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
  }
}

/**
 * Manages a real `cloudflared` child process per tunnel. The token is passed
 * through the child environment (TUNNEL_TOKEN), never argv, logs or the DB.
 * Fails closed when the binary is missing or spawn errors.
 */
export function createCloudflaredProcessTransport(options: {
  tokenFor?: (envVar: string) => string | undefined;
  binary?: string;
} = {}): TunnelDaemonTransport {
  const children = new Map<string, ChildProcess>();
  const binary = options.binary ?? "cloudflared";
  const tokenFor = options.tokenFor ?? readEnv;
  return {
    async reconnect(input) {
      const envVar = input.tokenEnvVar ?? "CLOUDFLARE_TUNNEL_TOKEN_MAIN";
      const token = tokenFor(envVar);
      if (!token || !token.trim()) {
        return { connected: false, detail: { code: "PROVIDER_NOT_CONFIGURED", envVar } };
      }
      const existing = children.get(input.tunnelId);
      if (existing && existing.exitCode === null && !existing.killed) {
        return { connected: true, detail: { reused: true, pid: existing.pid ?? null } };
      }
      try {
        const ambient = rawEnv();
        const childEnv: Record<string, string> = { TUNNEL_TOKEN: token.trim() };
        for (const key of ["PATH", "Path", "HOME", "USERPROFILE", "SystemRoot", "TMPDIR", "TEMP", "TMP", "SSL_CERT_FILE", "SSL_CERT_DIR"]) {
          if (typeof ambient[key] === "string") childEnv[key] = ambient[key];
        }
        const child: ChildProcess = spawn(binary, ["tunnel", "--no-autoupdate", "run"], {
          env: childEnv as unknown as NodeJS.ProcessEnv,
          stdio: "ignore",
          windowsHide: true,
        });
        children.set(input.tunnelId, child);
        child.once("exit", () => {
          if (children.get(input.tunnelId) === child) children.delete(input.tunnelId);
        });
        const connected = await new Promise<boolean>((resolve) => {
          let settled = false;
          const done = (value: boolean) => {
            if (settled) return;
            settled = true;
            resolve(value);
          };
          child.once("spawn", () => done(true));
          child.once("error", () => done(false));
          setTimeout(() => done(child.exitCode === null && !child.killed), 1500).unref?.();
        });
        return connected
          ? { connected: true, detail: { pid: child.pid ?? null, binary } }
          : { connected: false, detail: { code: "TUNNEL_DAEMON_UNAVAILABLE", binary } };
      } catch {
        return { connected: false, detail: { code: "TUNNEL_DAEMON_UNAVAILABLE", binary } };
      }
    },
    async health(input) {
      const child = children.get(input.tunnelId);
      if (!child) return { ok: false, detail: { code: "DAEMON_NOT_RUNNING" } };
      const alive = child.exitCode === null && !child.killed;
      return { ok: alive, detail: { pid: child.pid ?? null, alive } };
    },
  };
}
