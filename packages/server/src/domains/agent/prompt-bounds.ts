/**
 * Prompt bounds for agent tasks.
 *
 * The loop was bounded in steps but the input was not: `POST /tasks` accepted a prompt of any size, and the
 * orchestrate path concatenated the latest message unbounded onto the trimmed history, so a single request could
 * carry hundreds of kilobytes into the model (SRV-EX-09).
 */
export const MAX_PROMPT_CHARS = 32_000;

/** One conversation turn is already trimmed to 2 000 chars; the newest message gets a larger, still finite budget. */
export const MAX_LATEST_MESSAGE_CHARS = 8_000;

export type PromptBoundResult =
  | { ok: true; prompt: string }
  | { ok: false; reason: "empty" | "too_long"; limit: number; length: number };

/** Validate an incoming prompt before it reaches the queue. */
export function boundPrompt(prompt: unknown, limit = MAX_PROMPT_CHARS): PromptBoundResult {
  if (typeof prompt !== "string" || !prompt.trim()) {
    return { ok: false, reason: "empty", limit, length: 0 };
  }
  if (prompt.length > limit) {
    return { ok: false, reason: "too_long", limit, length: prompt.length };
  }
  return { ok: true, prompt };
}

/** The newest message is concatenated separately, so it needs its own bound. */
export function boundLatestMessage(prompt: string, limit = MAX_LATEST_MESSAGE_CHARS): string {
  const trimmed = prompt.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}…`;
}
