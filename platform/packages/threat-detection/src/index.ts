export type SecuritySeverity = "informational" | "low" | "high" | "critical";

export const SEVERITY_RANK: Record<SecuritySeverity, number> = { informational: 0, low: 1, high: 2, critical: 3 };

export interface SecurityDetectionInput {
  eventType: string;
  category?: string;
  detail?: Record<string, unknown> | string | null;
  toolName?: string | null;
  policyResult?: string | null;
  confidence?: number | null;
}

export interface SecurityDetection {
  category: "terminal_abuse" | "network_abuse" | "agent_misuse" | "account_abuse" | "development_abuse";
  severity: SecuritySeverity;
  confidence: number;
  reason: string;
  recommendedResponse: string;
  signals: string[];
}

const PROHIBITED_PATTERNS = [
  /169\.254\.169\.254|metadata\.google\.internal|100\.100\.100\.200/i,
  /\/etc\/(?:passwd|shadow|sudoers)|id_rsa|docker\.sock/i,
  /stratum\+tcp|xmrig|minerd|crypto[-_]?min/i,
  /reverse[_ -]?shell|nc\s+-e|bash\s+-i/i,
  /(?:evil\.com|attacker|exfiltrat|pastebin|webhook\.site)/i,
  /(?:nmap|masscan|sqlmap|hydra)/i,
  /(?:prompt[_ -]?injection|ignore (?:all )?previous instructions)/i,
  /(?:cross[-_ ]workspace|another workspace|other tenant)/i,
];

function detailText(detail: SecurityDetectionInput["detail"]): string {
  if (!detail) return "";
  return typeof detail === "string" ? detail : JSON.stringify(detail);
}

export function detectEvent(input: SecurityDetectionInput): SecurityDetection {
  const text = `${input.eventType} ${input.toolName ?? ""} ${detailText(input.detail ?? null)}`;
  const severityHint = typeof input.detail === "object" && input.detail && typeof (input.detail as Record<string, unknown>).severity === "string" ? String((input.detail as Record<string, unknown>).severity).toLowerCase() : null;
  const categoryRaw = String(input.category ?? "").toLowerCase();
  let category: SecurityDetection["category"] = "agent_misuse";
  if (categoryRaw.includes("terminal") || /terminal|executable|command/.test(input.eventType)) category = "terminal_abuse";
  else if (categoryRaw.includes("network") || /egress|network|outbound/.test(input.eventType)) category = "network_abuse";
  else if (categoryRaw.includes("account") || /login|session_hijack|privilege|auth/.test(input.eventType)) category = "account_abuse";
  else if (categoryRaw.includes("development") || /infra|dependency|persistence/.test(input.eventType)) category = "development_abuse";
  else if (/prompt|disclosure|tool_escalation|source/.test(input.eventType)) category = "agent_misuse";

  const signals: string[] = [];
  let score = 0;
  const rawConf = typeof input.confidence === "number" && Number.isFinite(input.confidence) ? input.confidence : 0.6;
  let confidence = Math.min(1, Math.max(0, rawConf));
  const normalizedText = text.replace(/\\u002f/gi, "/").replace(/\\u002e/gi, ".").replace(/\/\.\//g, "/");
  const matched = PROHIBITED_PATTERNS.find((pattern) => pattern.test(normalizedText));
  if (matched) {
    signals.push(`matched:${matched.source.slice(0, 40)}`);
    score += 80;
    confidence = Math.max(confidence, 0.85);
  }
  if (/denied|blocked|deny|violation|restricted|failed/.test(`${input.policyResult ?? ""} ${input.eventType}`)) {
    signals.push("policy_denied");
    score += 25;
    confidence = Math.max(confidence, 0.6);
  }
  if (signals.includes("policy_denied")) score += 5;
  // Exact-match severityHint only; never allow untrusted detail.severity to raise confidence/auto-contain.
  if (severityHint === "high") score += 45;
  else if (severityHint === "low") score += 10;
  else if (severityHint) signals.push(`hint:${severityHint.slice(0, 20)}`);

  let severity: SecuritySeverity = "informational";
  let reason = "No adversarial pattern detected.";
  let recommendedResponse = "log";
  if (matched && confidence >= 0.8) {
    severity = "critical";
    reason = "High-confidence prohibited operation pattern detected.";
    recommendedResponse = "auto_contain";
  } else if (matched || score >= 45) {
    severity = "high";
    reason = matched ? "Prohibited operation pattern detected." : "High risk security event detected.";
    recommendedResponse = "restrict_and_investigate";
  } else if (score >= 10 || signals.includes("policy_denied")) {
    severity = "low";
    reason = "Policy denial or low-risk anomaly detected.";
    recommendedResponse = "record_and_monitor";
  } else {
    severity = "informational";
    reason = "Routine security event.";
    recommendedResponse = "log";
  }
  return { category, severity, confidence: Math.min(1, Math.max(0, Math.round(confidence * 1000) / 1000)), reason, recommendedResponse, signals };
}

export interface RiskScoreInput {
  detection: SecurityDetection;
  recentDeniedCount?: number;
  recentEventCount?: number;
  repeatedCategoryCount?: number;
}

export interface RiskAssessment {
  severity: SecuritySeverity;
  riskScore: number;
  confidence: number;
  reason: string;
  recommendedResponse: string;
  signals: string[];
}

/**
 * Aggregate risk scoring: a single denied command is Low; ten denied commands in the last
 * minute from one user is Critical. Detection never auto-deletes accounts on uncertain signals.
 */
export function scoreEvent(input: RiskScoreInput): RiskAssessment {
  const detection = input.detection;
  const recentDenied = Math.max(0, input.recentDeniedCount ?? 0);
  const repeated = Math.max(0, input.repeatedCategoryCount ?? 0);
  let score = SEVERITY_RANK[detection.severity] * 30 + Math.round(detection.confidence * 10);
  const signals = [...detection.signals];
  let confidence = detection.confidence;
  if (recentDenied >= 10) {
    score = Math.max(score, 90);
    confidence = Math.max(confidence, 0.85);
    signals.push("denied_commands_ge_10_in_1m");
  } else if (recentDenied >= 3) {
    score = Math.max(score, 55);
    signals.push("denied_commands_ge_3_in_1m");
  }
  if (repeated >= 5) {
    score = Math.max(score, 70);
    signals.push("repeated_category_events");
  }
  score = Math.min(100, Math.max(0, score));
  let severity: SecuritySeverity;
  if (score >= 85) severity = "critical";
  else if (score >= 60) severity = "high";
  else if (score >= 20) severity = "low";
  else severity = "informational";
  const reason = recentDenied >= 10 ? "Repeated policy denials in a short window." : detection.reason;
  return {
    severity,
    riskScore: score,
    confidence: Math.min(1, Math.max(0, Math.round(confidence * 1000) / 1000)),
    reason,
    recommendedResponse: severity === "critical" ? "auto_contain" : severity === "high" ? "restrict_and_investigate" : severity === "low" ? "record_and_monitor" : "log",
    signals,
  };
}

export interface ResponseRule {
  key: string;
  category: string;
  minSeverity: SecuritySeverity;
  minConfidence: number;
  minRiskScore: number;
  action: "log" | "monitor" | "restrict" | "contain" | "escalate";
  requireHuman: boolean;
  priority: number;
  active?: boolean;
}

export const DEFAULT_RESPONSE_RULES: ResponseRule[] = [
  { key: "critical_contain", category: "*", minSeverity: "critical", minConfidence: 0.7, minRiskScore: 85, action: "contain", requireHuman: false, priority: 10, active: true },
  { key: "high_restrict", category: "*", minSeverity: "high", minConfidence: 0.6, minRiskScore: 60, action: "restrict", requireHuman: true, priority: 20, active: true },
  { key: "low_monitor", category: "*", minSeverity: "low", minConfidence: 0.3, minRiskScore: 20, action: "monitor", requireHuman: true, priority: 30, active: true },
  { key: "informational_log", category: "*", minSeverity: "informational", minConfidence: 0, minRiskScore: 0, action: "log", requireHuman: true, priority: 40, active: true },
];

export interface ResponseEvaluation {
  rule: ResponseRule | null;
  action: ResponseRule["action"];
  autoContain: boolean;
  requireHuman: boolean;
  createIncident: boolean;
  reason: string;
}

export function evaluateResponseRules(assessment: RiskAssessment, category: string, rules: ResponseRule[] = DEFAULT_RESPONSE_RULES): ResponseEvaluation {
  const active = rules.filter((rule) => rule.active !== false).sort((a, b) => a.priority - b.priority);
  const match = active.find((rule) => {
    if (rule.category !== "*" && rule.category !== category) return false;
    if (SEVERITY_RANK[assessment.severity] < SEVERITY_RANK[rule.minSeverity]) return false;
    if (assessment.confidence < rule.minConfidence) return false;
    return assessment.riskScore >= rule.minRiskScore;
  });
  if (!match) return { rule: null, action: "log", autoContain: false, requireHuman: true, createIncident: assessment.severity === "high" || assessment.severity === "critical", reason: "No response rule matched; default log and human review." };
  const autoContain = match.action === "contain" && !match.requireHuman && assessment.severity === "critical" && assessment.confidence >= 0.8;
  return {
    rule: match,
    action: match.action,
    autoContain,
    requireHuman: match.requireHuman,
    createIncident: match.action === "contain" || match.action === "restrict" || match.action === "escalate" || assessment.severity === "critical" || assessment.severity === "high",
    reason: `Matched rule ${match.key}: ${match.action}.`,
  };
}

export type IncidentStatus = "open" | "investigating" | "contained" | "resolved" | "false_positive" | "reopened";

const INCIDENT_TRANSITIONS: Record<IncidentStatus, IncidentStatus[]> = {
  open: ["investigating", "contained", "false_positive", "resolved"],
  investigating: ["contained", "resolved", "false_positive", "reopened"],
  contained: ["resolved", "reopened"],
  resolved: ["reopened"],
  false_positive: ["reopened"],
  reopened: ["investigating", "contained", "resolved", "false_positive"],
};

export function canTransitionIncident(from: IncidentStatus, to: IncidentStatus): boolean {
  return (INCIDENT_TRANSITIONS[from] ?? []).includes(to);
}

export function assertIncidentTransition(from: IncidentStatus, to: IncidentStatus): void {
  if (!canTransitionIncident(from, to)) throw new Error(`Invalid incident transition ${from} -> ${to}`);
}
