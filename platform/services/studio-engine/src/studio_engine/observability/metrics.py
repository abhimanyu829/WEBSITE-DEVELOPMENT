from __future__ import annotations

from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram, generate_latest, CONTENT_TYPE_LATEST

REGISTRY = CollectorRegistry()

AGENT_TASK_DURATION = Histogram("studio_agent_task_duration_seconds", "Studio agent task duration", ["mode", "status"], registry=REGISTRY, buckets=(0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300))
AGENT_TOOL_CALLS = Counter("studio_agent_tool_calls_total", "Studio tool calls", ["tool", "status"], registry=REGISTRY)
LLM_REQUEST_DURATION = Histogram("studio_llm_request_duration_seconds", "Studio LLM request duration", ["profile", "provider"], registry=REGISTRY)
LLM_TOKENS = Counter("studio_llm_tokens_total", "Studio LLM tokens", ["profile", "direction"], registry=REGISTRY)
LLM_COST = Counter("studio_llm_cost_usd_total", "Studio LLM cost in USD", ["profile"], registry=REGISTRY)
RETRIEVAL_DURATION = Histogram("studio_retrieval_duration_seconds", "Studio hybrid retrieval duration", ["strategy"], registry=REGISTRY)
RETRIEVAL_RESULTS = Histogram("studio_retrieval_results_count", "Studio retrieval result count", registry=REGISTRY, buckets=(0, 1, 3, 5, 10, 15, 30, 50))
SANDBOX_PROVISION_DURATION = Histogram("studio_sandbox_provision_duration_seconds", "Studio sandbox provision duration", ["provider"], registry=REGISTRY)
SANDBOX_RECOVERY = Counter("studio_sandbox_recovery_total", "Studio sandbox recoveries", ["reason"], registry=REGISTRY)
VERIFICATION_CHECKS = Counter("studio_verification_checks_total", "Studio verification checks", ["check", "result"], registry=REGISTRY)
MODE_CLASSIFICATIONS = Counter("studio_mode_classification_total", "Studio mode classifications", ["mode", "confidence_bucket"], registry=REGISTRY)
QUOTA_DENIED = Counter("studio_edit_quota_denied_total", "Studio edit quota denials", registry=REGISTRY)
INDEX_DURATION = Histogram("studio_template_index_duration_seconds", "Studio template index duration", ["size_bucket"], registry=REGISTRY)
INDEX_FILES = Histogram("studio_template_index_files", "Studio template indexed file count", registry=REGISTRY, buckets=(1, 5, 15, 50, 200, 1000, 5000))
CROSS_TENANT_ATTEMPTS = Counter("studio_cross_tenant_attempt_total", "Studio cross-tenant access attempts", registry=REGISTRY)
ACTIVE_SANDBOXES = Gauge("studio_active_sandboxes", "Studio active sandboxes", registry=REGISTRY)


def render_metrics() -> tuple[bytes, str]:
    return generate_latest(REGISTRY), CONTENT_TYPE_LATEST


def confidence_bucket(confidence: float) -> str:
    if confidence >= 0.9:
        return "0.9-1.0"
    if confidence >= 0.7:
        return "0.7-0.9"
    if confidence >= 0.5:
        return "0.5-0.7"
    return "0.0-0.5"
