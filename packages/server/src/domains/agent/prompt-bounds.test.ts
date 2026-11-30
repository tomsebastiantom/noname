import { describe, expect, it } from "vitest";
import { buildOrchestrateUserPrompt, type ConversationTurn } from "./mastra/orchestrate-prompt";
import {
  boundLatestMessage,
  boundPrompt,
  MAX_LATEST_MESSAGE_CHARS,
  MAX_PROMPT_CHARS,
} from "./prompt-bounds";

/**
 * SRV-EX-09: the agent loop was bounded in steps and unbounded in input — a 400 KB prompt was accepted, and the
 * orchestrate path concatenated the newest message without a limit.
 */
describe("prompt bounds", () => {
  it("rejects an empty prompt", () => {
    expect(boundPrompt("   ")).toEqual({
      ok: false,
      reason: "empty",
      limit: MAX_PROMPT_CHARS,
      length: 0,
    });
    expect(boundPrompt(undefined)).toMatchObject({ ok: false, reason: "empty" });
  });

  it("rejects a prompt over the limit and reports both numbers", () => {
    const prompt = "x".repeat(MAX_PROMPT_CHARS + 1);
    const result = boundPrompt(prompt);

    expect(result).toEqual({
      ok: false,
      reason: "too_long",
      limit: MAX_PROMPT_CHARS,
      length: MAX_PROMPT_CHARS + 1,
    });
  });

  it("accepts a prompt at the limit", () => {
    const prompt = "x".repeat(MAX_PROMPT_CHARS);
    expect(boundPrompt(prompt)).toEqual({ ok: true, prompt });
  });

  it("truncates only the newest message when assembling an orchestrate prompt", () => {
    const latest = boundLatestMessage("y".repeat(MAX_LATEST_MESSAGE_CHARS + 500));
    expect(latest.length).toBe(MAX_LATEST_MESSAGE_CHARS + 1); // + the ellipsis
    expect(latest.endsWith("…")).toBe(true);

    const history: ConversationTurn[] = [{ role: "user", content: "earlier" }];
    const assembled = buildOrchestrateUserPrompt(
      "z".repeat(MAX_LATEST_MESSAGE_CHARS + 500),
      history,
    );
    expect(assembled.length).toBeLessThan(MAX_LATEST_MESSAGE_CHARS + 500);
    expect(assembled).toContain("Previous conversation on this page:");
  });
});
