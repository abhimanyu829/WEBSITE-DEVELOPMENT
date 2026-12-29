import { emailOutboxConsumerJob } from "./email-outbox-consumer";
import { emailProviderHealthCheckJob } from "./email-provider-health-check";
import { emailDomainVerifyPollJob } from "./email-domain-verify-poll";
import { emailAutomationSchedulerJob } from "./email-automation-scheduler";
import { emailAnalyticsRollupJob } from "./email-analytics-rollup";
import { emailDlqRetryJob } from "./email-dlq-retry";
import { emailSuppressionCleanupJob } from "./email-suppression-cleanup";
import { emailSubscriptionLifecycleJob } from "./email-subscription-lifecycle";
import { sandboxAdapterHealthJob } from "./sandbox-adapter-health";
import { serverHealthPollJob } from "./server-health-poll";
import { tunnelHealthCheckJob } from "./tunnel-health-check";
import { subdomainTunnelSyncJob } from "./subdomain-tunnel-sync";
import { loadBalancerRebalanceJob } from "./load-balancer-rebalance";
import { customProviderHealthJob } from "./custom-provider-health";
import { adminAccessAttemptsCleanupJob } from "./admin-access-attempts-cleanup";
import { invoiceRetryJob } from "./invoice-retry";
import { invoiceReconcileJob } from "./invoice-reconcile";
import { provisionSandboxOnProjectCreateJob } from "./provision-sandbox-on-project-create";
import { rebuildIndexOnFileChangeJob } from "./rebuild-index-on-file-change";
import { sandboxHeartbeatKeepaliveJob } from "./sandbox-heartbeat-keepalive";

export const INVOICE_JOB_MODULES = [invoiceRetryJob, invoiceReconcileJob] as const;
export const STUDIO_JOB_MODULES = [provisionSandboxOnProjectCreateJob, rebuildIndexOnFileChangeJob, sandboxHeartbeatKeepaliveJob] as const;

export const EMAIL_JOB_MODULES = [
  emailOutboxConsumerJob,
  emailProviderHealthCheckJob,
  emailDomainVerifyPollJob,
  emailAutomationSchedulerJob,
  emailAnalyticsRollupJob,
  emailDlqRetryJob,
  emailSuppressionCleanupJob,
  emailSubscriptionLifecycleJob,
] as const;

export const PRODUCTION_UPGRADE_JOB_MODULES = [
  sandboxAdapterHealthJob,
  serverHealthPollJob,
  tunnelHealthCheckJob,
  subdomainTunnelSyncJob,
  loadBalancerRebalanceJob,
  customProviderHealthJob,
  adminAccessAttemptsCleanupJob,
  ...INVOICE_JOB_MODULES,
  ...STUDIO_JOB_MODULES,
  ...EMAIL_JOB_MODULES,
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
  "studio-sandbox-provision": provisionSandboxOnProjectCreateJob.endpoint,
  "studio-index-rebuild": rebuildIndexOnFileChangeJob.endpoint,
  "studio-sandbox-heartbeat": sandboxHeartbeatKeepaliveJob.endpoint,
  "email-outbox-consumer": emailOutboxConsumerJob.endpoint,
  "email-provider-health-check": emailProviderHealthCheckJob.endpoint,
  "email-domain-verify-poll": emailDomainVerifyPollJob.endpoint,
  "email-automation-scheduler": emailAutomationSchedulerJob.endpoint,
  "email-analytics-rollup": emailAnalyticsRollupJob.endpoint,
  "email-dlq-retry": emailDlqRetryJob.endpoint,
  "email-suppression-cleanup": emailSuppressionCleanupJob.endpoint,
  "email-subscription-lifecycle": emailSubscriptionLifecycleJob.endpoint,
} as const;

export { emailOutboxConsumerJob, emailProviderHealthCheckJob, emailDomainVerifyPollJob, emailAutomationSchedulerJob, emailAnalyticsRollupJob, emailDlqRetryJob, emailSuppressionCleanupJob, emailSubscriptionLifecycleJob, sandboxAdapterHealthJob, serverHealthPollJob, tunnelHealthCheckJob, subdomainTunnelSyncJob, loadBalancerRebalanceJob, customProviderHealthJob, adminAccessAttemptsCleanupJob, invoiceRetryJob, invoiceReconcileJob, provisionSandboxOnProjectCreateJob, rebuildIndexOnFileChangeJob, sandboxHeartbeatKeepaliveJob };
