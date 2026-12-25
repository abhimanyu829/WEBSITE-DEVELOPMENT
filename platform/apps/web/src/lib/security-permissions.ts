export const ALL_SECURITY_PERMISSIONS = [
  "security.session.inspect",
  "security.session.terminate",
  "security.workspace.isolate",
  "security.account.suspend",
  "security.policy.manage",
  "agent.model.manage",
  "agent.terminal_policy.manage",
  "project.source.inspect",
  "project.change.inspect",
  "project.change.rollback",
  "infrastructure.inspect",
  "connector.policy.manage",
  "mcp.policy.manage",
  "security.incident.resolve",
  "security.audit.read",
  "skill.edit",
  "skill.approve",
  "prompt.manage",
  "deployment.sandbox.adapter.manage",
  "deployment.target.manage",
  "deployment.server.manage",
  "deployment.server.drain",
  "domains.subdomain.manage",
  "domains.cloudflare.tunnel.manage",
  "model.provider.manage",
] as const;

export type SecurityPermission = (typeof ALL_SECURITY_PERMISSIONS)[number];

export function resolveSecurityPermissions(input: { isElevatedAdmin: boolean; email: string; claimPermissions?: unknown; envSecurityAdminEmails?: string[] }): SecurityPermission[] {
  if (input.isElevatedAdmin) return [...ALL_SECURITY_PERMISSIONS];
  const email = input.email.toLowerCase();
  if ((input.envSecurityAdminEmails ?? []).map((e) => e.toLowerCase()).includes(email)) return [...ALL_SECURITY_PERMISSIONS];
  const claimed = Array.isArray(input.claimPermissions) ? input.claimPermissions.map(String) : [];
  return ALL_SECURITY_PERMISSIONS.filter((permission) => claimed.includes(permission));
}

export function hasSecurityPermission(auth: { isPlatformAdmin: boolean; isElevatedAdmin?: boolean; securityPermissions?: string[] }, permission: SecurityPermission): boolean {
  if (!auth.isPlatformAdmin) return false;
  if (auth.isElevatedAdmin) return true;
  return Boolean(auth.securityPermissions?.includes(permission));
}
