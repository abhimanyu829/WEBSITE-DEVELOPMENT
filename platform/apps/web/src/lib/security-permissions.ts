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
  "billing.company.manage",
  "invoices.manage",
  "invoices.void",
  "invoices.refund",
  "invoices.export",
  "email.template.edit",
  "email.template.approve",
  "email.provider.manage",
  "email.category.manage",
  "email.automation.manage",
  "email.test.send",
  "email.queue.manage",
  "email.analytics.view",
] as const;

export type SecurityPermission = (typeof ALL_SECURITY_PERMISSIONS)[number];

/**
 * Non-destructive admin-panel permissions granted to allowlisted platform admins
 * before separate elevated/destructive verification. Destructive operations
 * (terminating sessions, suspending accounts, isolating workspaces, refunds,
 * voiding invoices, source inspection, rollbacks) strictly require elevation.
 */
export const NON_ELEVATED_ADMIN_PERMISSIONS: readonly SecurityPermission[] = [
  "security.session.inspect",
  "project.change.inspect",
  "infrastructure.inspect",
  "security.audit.read",
  "model.provider.manage",
  "agent.model.manage",
  "email.template.edit",
  "email.template.approve",
  "email.provider.manage",
  "email.category.manage",
  "email.automation.manage",
  "email.test.send",
  "email.queue.manage",
  "email.analytics.view",
];

export function resolveSecurityPermissions(input: { isElevatedAdmin: boolean; isPlatformAdmin?: boolean; email: string; claimPermissions?: unknown; envSecurityAdminEmails?: string[] }): SecurityPermission[] {
  if (input.isElevatedAdmin) return [...ALL_SECURITY_PERMISSIONS];
  const email = input.email.toLowerCase();
  const base = input.isPlatformAdmin ? [...NON_ELEVATED_ADMIN_PERMISSIONS] : [];
  if ((input.envSecurityAdminEmails ?? []).map((e) => e.toLowerCase()).includes(email)) {
    // Never grant invoice void/refund solely via SECURITY_ADMIN_EMAILS without elevated admin.
    return ALL_SECURITY_PERMISSIONS.filter((permission) => permission !== "invoices.void" && permission !== "invoices.refund");
  }
  const claimed = Array.isArray(input.claimPermissions) ? input.claimPermissions.map(String) : [];
  return ALL_SECURITY_PERMISSIONS.filter((permission) => base.includes(permission) || claimed.includes(permission));
}

export function hasSecurityPermission(auth: { isPlatformAdmin: boolean; isElevatedAdmin?: boolean; securityPermissions?: string[] }, permission: SecurityPermission): boolean {
  if (!auth.isPlatformAdmin) return false;
  if (auth.isElevatedAdmin) return true;
  return Boolean(auth.securityPermissions?.includes(permission));
}
