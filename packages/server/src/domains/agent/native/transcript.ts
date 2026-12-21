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
  /** Omitted on resume: the continuation prompt is appended after the parked batch results. */
  prompt?: string;
  history?: readonly CanonicalMessage[];
}): CanonicalMessage[] {
  const messages: CanonicalMessage[] = [];
  if (input.system?.trim()) messages.push(message("system", input.system.trim()));
  if (input.history?.length) messages.push(...cloneTranscript(input.history));
  if (input.prompt !== undefined) messages.push(message("user", input.prompt));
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
  /** True when the newest turn plus system prompt cannot fit the bound; the caller must fail closed. */
  overflow: boolean;
}

/**
 * Explicit, bounded truncation. Drop the oldest non-system turn groups, keeping each assistant
 * tool call with its tool results, until the serialised transcript (including the marker) fits
 * `maxChars`. If even the newest turn does not fit, replace its oversized payloads (text, tool
 * arguments/results, reasoning) with explicit truncation markers. If the bound still cannot be
 * met (for example a huge system prompt), return `overflow: true`; the loop then fails closed
 * instead of sending an unbounded transcript.
 */
export function truncateTranscript(
  messages: readonly CanonicalMessage[],
  options: { maxChars: number },
): TruncationResult {
  const limit = Math.max(1, Math.floor(options.maxChars));
  const current = cloneTranscript(messages);
  if (serializedSize(current) <= limit) {
    return { messages: current, truncated: false, removed: 0, overflow: false };
  }

  const systemMessages = current.filter((entry) => entry.role === "system");
  const rest = current.filter((entry) => entry.role !== "system");
  const groups = turnGroups(rest);
  const marker = (removed: number, compacted: boolean): CanonicalMessage =>
    message(
      "user",
      `[transcript truncated: ${removed} earlier turn group(s) omitted${
        compacted ? "; newest payload abbreviated" : ""
      }]`,
    );
  const build = (removed: number, groupList: CanonicalMessage[][], compacted = false) => [
    ...systemMessages,
    marker(removed, compacted),
    ...groupList.flat(),
  ];

  let removed = 0;
  while (groups.length > 1) {
    groups.shift();
    removed += 1;
    if (serializedSize(build(removed, groups)) <= limit) break;
  }

  const kept = groups.flat();
  let next = [...systemMessages, marker(removed, false), ...kept];
  let compacted = false;
  let steps = 0;
  while (serializedSize(next) > limit) {
    if (steps >= 200) return { messages: next, truncated: true, removed, overflow: true };
    steps += 1;
    const changed = shrinkLargestPayload(kept, 0);
    if (!changed) return { messages: next, truncated: true, removed, overflow: true };
    compacted = true;
    next = [...systemMessages, marker(removed, compacted), ...kept];
  }
  return { messages: next, truncated: true, removed, overflow: false };
}

function payloadSize(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch (cause) {
    void cause;
    return 0;
  }
}

const TRUNCATED_MARKER = { __transcript_truncated: true } as const;

function alreadyTruncated(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "__transcript_truncated" in (value as Record<string, unknown>)
  );
}

/** Shrink the largest shrinkable non-system part by half (or replace it with a marker). */
function shrinkLargestPayload(messages: CanonicalMessage[], firstNonSystem: number): boolean {
  let best: { messageIndex: number; partIndex: number; size: number } | undefined;
  for (let messageIndex = firstNonSystem; messageIndex < messages.length; messageIndex += 1) {
    const entry = messages[messageIndex];
    if (!entry) continue;
    for (let partIndex = 0; partIndex < entry.content.length; partIndex += 1) {
      const part = entry.content[partIndex];
      if (!part) continue;
      let size = 0;
      let shrinkable = false;
      if (part.type === "text") {
        size = part.text.length;
        shrinkable = part.text.length > 32 && part.text !== "[transcript payload truncated]";
      } else if (part.type === "tool_result") {
        if (!alreadyTruncated(part.result)) {
          size = payloadSize(part.result);
          shrinkable = size > 64;
        }
      } else if (part.type === "tool_call") {
        if (!alreadyTruncated(part.args)) {
          size = payloadSize(part.args);
          shrinkable = size > 64;
        }
      } else if (part.type === "reasoning") {
        size = part.text.length;
        shrinkable = part.text.length > 0 || part.providerOptions !== undefined;
      }
      if (shrinkable && (!best || size > best.size)) {
        best = { messageIndex, partIndex, size };
      }
    }
  }
  if (!best) return false;
  const entry = messages[best.messageIndex];
  const part = entry?.content[best.partIndex];
  if (!entry || !part) return false;
  if (part.type === "text") {
    part.text = `${part.text.slice(0, Math.max(0, Math.floor(part.text.length / 2)))}…[truncated]`;
    return true;
  }
  if (part.type === "tool_result") {
    part.result = {
      ...TRUNCATED_MARKER,
      originalChars: payloadSize(part.result),
    };
    return true;
  }
  if (part.type === "tool_call") {
    part.args = {
      ...TRUNCATED_MARKER,
      originalChars: payloadSize(part.args),
    };
    return true;
  }
  if (part.type === "reasoning") {
    // A truncated thinking block with its original signature would be invalid. Replace it with
    // a plain text marker rather than deleting the only part and leaving an empty message.
    entry.content[best.partIndex] = { type: "text", text: "[reasoning omitted]" };
    return true;
  }
  return false;
}
