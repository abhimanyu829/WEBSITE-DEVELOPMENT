export type StudioTaskType =
  | "TEXT_CHANGE"
  | "COLOR_STYLE"
  | "LAYOUT_UI"
  | "FEATURE_ADD"
  | "BUG_FIX"
  | "BACKEND_ADD"
  | "TEST_FIX"
  | "MIXED";

export interface StudioTaskClassification {
  taskType: StudioTaskType;
  taskTypes: StudioTaskType[];
  reasoning: string;
  approvalLevel: 1 | 2 | 3;
}

export function classifyStudioTask(promptInput: string): StudioTaskClassification {
  const prompt = String(promptInput ?? "").toLowerCase();
  const types: StudioTaskType[] = [];
  if (/\b(color|colour|background|dark mode|light mode|theme|palette|white|black|#(?:[0-9a-f]{3}){1,2})\b/.test(prompt)) types.push("COLOR_STYLE");
  if (/\b(rename|brand|name of|title|headline|subtitle|copy|text|word|replace)\b/.test(prompt)) types.push("TEXT_CHANGE");
  if (/\b(header|button|nav|menu|layout|section|page|about|footer|align|spacing|responsive)\b/.test(prompt)) types.push("LAYOUT_UI");
  if (/\b(not working|broken|fix|error|bug|console)\b/.test(prompt)) types.push("BUG_FIX");
  if (/\b(api|endpoint|route|backend|server|database|table|migration|auth|webhook)\b/.test(prompt)) types.push("BACKEND_ADD");
  if (/\b(test|vitest|jest|spec|typecheck)\b/.test(prompt)) types.push("TEST_FIX");
  if (/\b(feature|component|form|add a|add an|create a|build a)\b/.test(prompt) && types.length === 0) types.push("FEATURE_ADD");
  if (types.length === 0) types.push("TEXT_CHANGE");
  const primary: StudioTaskType = types.includes("BACKEND_ADD")
    ? "BACKEND_ADD"
    : types.includes("COLOR_STYLE")
      ? "COLOR_STYLE"
      : types.includes("LAYOUT_UI") && !types.includes("TEXT_CHANGE")
        ? "LAYOUT_UI"
        : types.includes("BUG_FIX") && !types.includes("TEXT_CHANGE")
          ? "BUG_FIX"
          : types.includes("TEXT_CHANGE")
            ? "TEXT_CHANGE"
            : types[0]!;
  const taskType: StudioTaskType = /about\s+(section|page)|header\s+(button|nav)|button.*not working|not working.*button/.test(prompt) ? "LAYOUT_UI" : primary;
  const styleTypes = types.length > 1 && !types.every((t) => t === types[0]) && !/about\s+(section|page)|header\s+(button|nav)/.test(prompt) ? "MIXED" : taskType;
  const approvalLevel: 1 | 2 | 3 = types.includes("BACKEND_ADD") ? 2 : 1;
  return {
    taskType: styleTypes as StudioTaskType,
    taskTypes: types,
    reasoning: `Classified as ${styleTypes} (${types.join(", ")}).`,
    approvalLevel,
  };
}
