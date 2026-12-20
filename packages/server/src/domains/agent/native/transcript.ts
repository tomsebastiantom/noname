import type { CanonicalMessage, CanonicalPart, ToolCall } from "./types";

/**
 * AR-C1 canonical transcript.
 *
 * The transcript is ours: roles, tool_call ids, tool results/errors and content parts are recorded
 * here, not left in a provider's conversation state. Provider adapters map this shape to/from the
 * wire and preserve `providerOptions` (notably Anthropic's signed thinking blocks) across turns.
 */

export function message(
  role: CanonicalMessage["role"],
  content: CanonicalPart[] | string,
  providerOptions?: Record<string, unknown>,
): CanonicalMessage {
  return {
    role,
    content: typeof content === "string" ? [{ type: "text", text: content }] : content,
    ...(providerOptions ? { providerOptions } : {}),
  };
}

export function textPart(text: string): CanonicalPart {
  return { type: "text", text };
}

export function assistantMessage(parts: CanonicalPart[]): CanonicalMessage {
  return { role: "assistant", content: parts };
}

export function toolResultMessage(
  results: Array<{
    toolCallId: string;
    toolName: string;
    result: unknown;
    error?: { type: string; message: string };
  }>,
): CanonicalMessage {
  return {
    role: "tool",
    content: results.map((entry) => ({
      type: "tool_result" as const,
      toolCallId: entry.toolCallId,
      toolName: entry.toolName,
      result: entry.result,
      ...(entry.error ? { error: entry.error } : {}),
    })),
  };
}

export function textOf(message: CanonicalMessage): string {
  return message.content
    .filter((part): part is Extract<CanonicalPart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
}

export function toolCallsOf(message: CanonicalMessage): ToolCall[] {
  return message.content
    .filter(
      (part): part is Extract<CanonicalPart, { type: "tool_call" }> => part.type === "tool_call",
    )
    .map((part) => ({
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      args: part.args,
      ...(part.providerOptions ? { providerOptions: part.providerOptions } : {}),
    }));
}

export function cloneTranscript(messages: readonly CanonicalMessage[]): CanonicalMessage[] {
  return structuredClone(messages) as CanonicalMessage[];
}

/** Build the initial transcript: system prompt (when supplied), prior user/assistant turns, prompt. */
export function initialTranscript(input: {
  system?: string;
  prompt: string;
  history?: readonly CanonicalMessage[];
}): CanonicalMessage[] {
  const messages: CanonicalMessage[] = [];
  if (input.system?.trim()) messages.push(message("system", input.system.trim()));
  if (input.history?.length) messages.push(...cloneTranscript(input.history));
  messages.push(message("user", input.prompt));
  return messages;
}

function serializedSize(messages: readonly CanonicalMessage[]): number {
  return JSON.stringify(messages).length;
}

/** A turn is one user message or one assistant message plus the tool results that answer it. */
function turnGroups(messages: readonly CanonicalMessage[]): CanonicalMessage[][] {
  const groups: CanonicalMessage[][] = [];
  for (const entry of messages) {
    const last = groups[groups.length - 1];
    if (entry.role === "tool" && last && last[0]?.role === "assistant") {
      last.push(entry);
      continue;
    }
    groups.push([entry]);
  }
  return groups;
}

export interface TruncationResult {
  messages: CanonicalMessage[];
  truncated: boolean;
  removed: number;
}

/**
 * Explicit, bounded truncation: drop the oldest non-system turn groups until the serialised
 * transcript fits `maxChars`, then prepend a deterministic marker. The newest turn is never split
 * from its tool results. Because the marker records the omission, a truncated transcript never
 * masquerades as the complete conversation.
 */
export function truncateTranscript(
  messages: readonly CanonicalMessage[],
  options: { maxChars: number },
): TruncationResult {
  const limit = Math.max(1, Math.floor(options.maxChars));
  const current = cloneTranscript(messages);
  if (serializedSize(current) <= limit) {
    return { messages: current, truncated: false, removed: 0 };
  }

  const systemMessages = current.filter((entry) => entry.role === "system");
  const rest = current.filter((entry) => entry.role !== "system");
  const groups = turnGroups(rest);
  let removed = 0;
  while (groups.length > 1) {
    const candidate = [...systemMessages, ...groups.slice(1).flat()];
    if (serializedSize(candidate) <= limit) break;
    groups.shift();
    removed += 1;
  }
  // If even the newest group is over the limit, keep it: a tool result must not be cut in half.
  const kept = [...systemMessages, ...groups.flat()];
  if (removed === 0) {
    return { messages: kept, truncated: true, removed: 0 };
  }
  const marker: CanonicalMessage = message(
    "user",
    `[transcript truncated: ${removed} earlier turn group(s) omitted]`,
  );
  const next = [...systemMessages, marker, ...groups.flat()];
  return { messages: next, truncated: true, removed };
}
