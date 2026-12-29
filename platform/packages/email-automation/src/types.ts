export type AutomationCondition =
  | null
  | undefined
  | Record<string, unknown>
  | { and: AutomationCondition[] }
  | { or: AutomationCondition[] }
  | { not: AutomationCondition }
  | { field: string; operator?: string; op?: string; value?: unknown };

export interface AutomationAction {
  type: string;
  templateKey?: string;
  eventKey?: string;
  condition?: AutomationCondition;
  then?: AutomationAction[];
  else?: AutomationAction[];
  durationSeconds?: number;
  minutes?: number;
  hours?: number;
  days?: number;
  recipient?: string;
  variables?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AutomationRuleRow {
  id: string;
  rule_key: string;
  display_name: string;
  description?: string | null;
  trigger_event_key: string;
  conditions?: Record<string, unknown> | null;
  actions: AutomationAction[];
  is_enabled: boolean;
  test_mode?: boolean;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface AutomationRunRow {
  id: string;
  rule_id: string;
  trigger_event_id?: string | null;
  org_id?: string | null;
  user_id?: string | null;
  current_step: number;
  status: "running" | "waiting" | "completed" | "failed" | "stopped";
  context: Record<string, unknown>;
  next_action_at?: string | null;
  started_at?: string;
  completed_at?: string | null;
  last_error?: string | null;
}

export type EmitTemplateFn = (eventKey: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
