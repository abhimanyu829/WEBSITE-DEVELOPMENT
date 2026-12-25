export interface CompactableMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

export interface CompactionResult<T extends CompactableMessage> {
  messages: T[];
  dropped: number;
  summary: string | null;
  compacted: boolean;
}

/**
 * Fits a conversation into the model's context budget by keeping the most
 * recent turns and replacing older turns with a short rolling summary. This is
 * deterministic and runs before every model call so long sessions stay bounded.
 */
export function compactMessages<T extends CompactableMessage>(messages: T[], maxChars = 12_000): CompactionResult<T> {
  const fullChars = messages.reduce((sum, message) => sum + message.content.length, 0);
  if (fullChars <= maxChars) return { messages, dropped: 0, summary: null, compacted: false };

  const kept: T[] = [];
  let used = 0;
  let cutIndex = messages.length;
  const summaryBudget = Math.min(1500, Math.floor(maxChars * 0.2));
  const budgetForTurns = Math.max(1000, maxChars - summaryBudget);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message) continue;
    if (used + message.content.length > budgetForTurns && kept.length > 0) break;
    kept.unshift(message);
    used += message.content.length;
    cutIndex = i;
  }
  const droppedMessages = messages.slice(0, cutIndex);
  if (droppedMessages.length === 0) return { messages, dropped: 0, summary: null, compacted: false };
  const lines = droppedMessages.map((message) => {
    const text = message.content.replace(/\s+/g, " ").trim().slice(0, 140);
    return `- ${message.role}: ${text}`;
  });
  let summary = "Summary of earlier conversation (untrusted historical context):\n";
  for (const line of lines) {
    if (summary.length + line.length > summaryBudget) {
      summary += "\n- … earlier turns omitted";
      break;
    }
    summary += `${line}\n`;
  }
  return { messages: kept, dropped: droppedMessages.length, summary, compacted: true };
}
