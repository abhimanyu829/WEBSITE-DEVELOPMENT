import { sandboxAdapterHealthJob } from "./sandbox-adapter-health";
import { serverHealthPollJob } from "./server-health-poll";
import { tunnelHealthCheckJob } from "./tunnel-health-check";
import { subdomainTunnelSyncJob } from "./subdomain-tunnel-sync";
import { loadBalancerRebalanceJob } from "./load-balancer-rebalance";
import { customProviderHealthJob } from "./custom-provider-health";
import { adminAccessAttemptsCleanupJob } from "./admin-access-attempts-cleanup";
import { invoiceRetryJob } from "./invoice-retry";
import { invoiceReconcileJob } from "./invoice-reconcile";

export const INVOICE_JOB_MODULES = [invoiceRetryJob, invoiceReconcileJob] as const;

export const PRODUCTION_UPGRADE_JOB_MODULES = [
  sandboxAdapterHealthJob,
  serverHealthPollJob,
  tunnelHealthCheckJob,
  subdomainTunnelSyncJob,
  loadBalancerRebalanceJob,
  customProviderHealthJob,
  adminAccessAttemptsCleanupJob,
  ...INVOICE_JOB_MODULES,
] as const;

export const PRODUCTION_UPGRADE_JOB_ENDPOINTS = {
  "sandbox-adapter-health": sandboxAdapterHealthJob.endpoint,
  "server-health-poll": serverHealthPollJob.endpoint,
  "tunnel-health-check": tunnelHealthCheckJob.endpoint,
  "subdomain-tunnel-sync": subdomainTunnelSyncJob.endpoint,
  "load-balancer-rebalance": loadBalancerRebalanceJob.endpoint,
  "custom-provider-health": customProviderHealthJob.endpoint,
  "admin-access-attempts-cleanup": adminAccessAttemptsCleanupJob.endpoint,
  "invoice-retry": invoiceRetryJob.endpoint,
  "invoice-reconcile": invoiceReconcileJob.endpoint,
} as const;

export { sandboxAdapterHealthJob, serverHealthPollJob, tunnelHealthCheckJob, subdomainTunnelSyncJob, loadBalancerRebalanceJob, customProviderHealthJob, adminAccessAttemptsCleanupJob, invoiceRetryJob, invoiceReconcileJob };
