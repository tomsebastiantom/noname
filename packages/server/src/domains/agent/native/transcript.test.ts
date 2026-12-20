import { describe, expect, it } from "vitest";
import {
  assistantMessage,
  initialTranscript,
  message,
  toolResultMessage,
  truncateTranscript,
} from "./transcript";

function transcriptWithLargeToolResult() {
  return [
    message("system", "system"),
    message("user", `u${"x".repeat(1000)}`),
    assistantMessage([
      {
        type: "tool_call",
        toolCallId: "call_1",
        toolName: "readDocument",
        args: { documentId: "d1", padding: "y".repeat(1000) },
      },
    ]),
    toolResultMessage([
      {
        toolCallId: "call_1",
        toolName: "readDocument",
        result: { found: true, content: "z".repeat(4000) },
      },
    ]),
  ] as const;
}

describe("AR-C1 canonical transcript truncation", () => {
  it("returns the transcript unchanged when it fits", () => {
    const messages = initialTranscript({ system: "sys", prompt: "hello" });
    const result = truncateTranscript(messages, { maxChars: 10_000 });
    expect(result).toMatchObject({ truncated: false, removed: 0, overflow: false });
    expect(result.messages).toEqual(messages);
  });

  it("removes oldest turn groups with a marker and keeps the newest tool pair intact under the bound", () => {
    const messages = [...transcriptWithLargeToolResult()];
    const result = truncateTranscript(messages, { maxChars: 1500 });
    expect(result.truncated).toBe(true);
    expect(result.overflow).toBe(false);
    expect(result.removed).toBeGreaterThan(0);
    expect(JSON.stringify(result.messages).length).toBeLessThanOrEqual(1500);
    const marker = result.messages.find(
      (entry) =>
        entry.role === "user" && JSON.stringify(entry.content).includes("transcript truncated"),
    );
    expect(marker).toBeDefined();
    const assistant = result.messages.find((entry) => entry.role === "assistant");
    const tool = result.messages.find((entry) => entry.role === "tool");
    expect(assistant?.content[0]).toMatchObject({
      type: "tool_call",
      toolCallId: "call_1",
    });
    expect(tool?.content[0]).toMatchObject({
      type: "tool_result",
      toolCallId: "call_1",
    });
  });

  it("truncates the newest oversized payload with an explicit marker instead of exceeding the bound", () => {
    const messages = [
      message("system", "system"),
      assistantMessage([
        {
          type: "tool_call",
          toolCallId: "call_1",
          toolName: "readDocument",
          args: { documentId: "d1", padding: "y".repeat(2000) },
        },
      ]),
      toolResultMessage([
        {
          toolCallId: "call_1",
          toolName: "readDocument",
          result: { content: "z".repeat(4000) },
        },
      ]),
    ];
    const result = truncateTranscript(messages, { maxChars: 700 });
    expect(result.overflow).toBe(false);
    expect(JSON.stringify(result.messages).length).toBeLessThanOrEqual(700);
    expect(JSON.stringify(result.messages)).toContain("newest payload abbreviated");
    const tool = result.messages.find((entry) => entry.role === "tool");
    const part = tool?.content[0];
    expect(part?.type).toBe("tool_result");
    if (part?.type === "tool_result") {
      expect(part.toolCallId).toBe("call_1");
      expect(part.result).toMatchObject({ __transcript_truncated: true });
    }
  });

  it("reports overflow when even the system prompt plus marker cannot fit", () => {
    const result = truncateTranscript([message("system", "s".repeat(500)), message("user", "u")], {
      maxChars: 50,
    });
    expect(result.overflow).toBe(true);
    expect(result.truncated).toBe(true);
  });

  it("replaces a shrunk reasoning part instead of leaving an empty assistant message", () => {
    const messages = [
      message("system", "sys"),
      assistantMessage([
        {
          type: "reasoning",
          text: "r".repeat(500),
          providerOptions: { anthropic: { signature: "s" } },
        },
      ]),
    ];
    const result = truncateTranscript(messages, { maxChars: 300 });
    expect(result.overflow).toBe(false);
    const assistant = result.messages.find((entry) => entry.role === "assistant");
    expect(assistant?.content.length).toBeGreaterThan(0);
    expect(assistant?.content[0]).toMatchObject({ type: "text", text: "[reasoning omitted]" });
    expect(JSON.stringify(result.messages).length).toBeLessThanOrEqual(300);
  });
});
