import { describe, expect, it } from "vitest";
import { createTraceContext } from "./context";
import {
  assertTraceKindFields,
  type BuildTraceObservationInput,
  buildTraceObservation,
  DEFAULT_TRACE_ATTRIBUTES,
  normalizeSpanError,
  resolveTraceAttributes,
} from "./observation";
import { DEFAULT_TRACE_POLICY } from "./payloads";
import type { TracePolicy } from "./types";
import { normalizeTokenUsage } from "./usage";

const RUN = "11111111-1111-4111-8111-111111111111";
const ROOT = "22222222-2222-4222-8222-222222222222";
const APPROVAL = "33333333-3333-4333-8333-333333333333";
const TRACE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function validInput(
  overrides: Partial<BuildTraceObservationInput> = {},
): BuildTraceObservationInput {
  const context = createTraceContext({ runId: RUN, rootRunId: RUN, traceId: TRACE });
  const emptyPayload = { inlineJson: "null", ref: null, sha256: null, bytes: null };
  return {
    orgId: "org-1",
    context,
    kind: "run",
    startedAt: new Date("2026-12-19T12:00:00.000Z"),
    endedAt: new Date("2026-12-19T12:00:01.000Z"),
    attributes: { ...DEFAULT_TRACE_ATTRIBUTES },
    status: "ok",
    usage: normalizeTokenUsage({ input: 1 }),
    args: { ...emptyPayload },
    result: { ...emptyPayload },
    policy: DEFAULT_TRACE_POLICY as TracePolicy,
    ...overrides,
  };
}

describe("trace observation construction negatives", () => {
  it("rejects invalid timing and status", () => {
    expect(() =>
      buildTraceObservation(
        validInput({
          endedAt: new Date("2026-12-19T11:59:59.000Z"),
        }),
      ),
    ).toThrowError(/endedAt cannot be before startedAt/);
    expect(() =>
      buildTraceObservation(validInput({ startedAt: new Date("not-a-date") })),
    ).toThrowError(/startedAt must be a valid Date/);
    expect(() => buildTraceObservation(validInput({ status: "mystery" as never }))).toThrowError(
      /Unknown trace span status/,
    );
    expect(() =>
      buildTraceObservation(
        validInput({
          context: {
            ...createTraceContext({ runId: RUN, rootRunId: RUN }),
            runId: RUN,
            rootRunId: ROOT,
            parentRunId: null,
          },
        }),
      ),
    ).toThrowError(/A root run must have runId equal to rootRunId/);
    expect(() => buildTraceObservation(validInput({ orgId: " " }))).toThrowError(/orgId must be/);
  });

  it("enforces kind-specific identity including the approval tool call link", () => {
    expect(() =>
      buildTraceObservation(
        validInput({
          kind: "model_attempt",
          attributes: { ...DEFAULT_TRACE_ATTRIBUTES },
        }),
      ),
    ).toThrowError(/provider is required for model_attempt/);
    expect(() =>
      buildTraceObservation(
        validInput({
          kind: "model_attempt",
          attributes: { ...DEFAULT_TRACE_ATTRIBUTES, provider: "openai" },
        }),
      ),
    ).toThrowError(/model is required for model_attempt/);
    expect(() =>
      buildTraceObservation(
        validInput({
          kind: "tool_call",
          attributes: { ...DEFAULT_TRACE_ATTRIBUTES },
        }),
      ),
    ).toThrowError(/toolName is required for tool_call/);
    expect(() =>
      buildTraceObservation(
        validInput({
          kind: "approval",
          attributes: { ...DEFAULT_TRACE_ATTRIBUTES, approvalId: APPROVAL },
        }),
      ),
    ).toThrowError(/toolCallId is required for approval/);
  });

  it("rejects approval decisions on other kinds and unknown decision values", () => {
    expect(() =>
      buildTraceObservation(validInput({ kind: "step", approvalDecision: "approved" })),
    ).toThrowError(/approvalDecision is only valid on an approval span/);
    expect(() =>
      buildTraceObservation(
        validInput({
          kind: "approval",
          attributes: {
            ...DEFAULT_TRACE_ATTRIBUTES,
            approvalId: APPROVAL,
            toolCallId: "call_1",
          },
          approvalDecision: "maybe" as never,
        }),
      ),
    ).toThrowError(/Unknown approvalDecision/);
  });

  it("rejects invalid or non-string attributes instead of trimming the wrong type", () => {
    expect(() => resolveTraceAttributes({ provider: 42 as never })).toThrowError(
      /provider must be a string/,
    );
    expect(() => resolveTraceAttributes({ name: "x".repeat(300) })).toThrowError(
      /name exceeds 256 characters/,
    );
    expect(() => resolveTraceAttributes({ retryOfSpanId: 42 as never })).toThrowError(
      /retryOfSpanId must be a span id string/,
    );
    expect(() => resolveTraceAttributes({ retryOfSpanId: "not-a-span" })).toThrowError(
      /retryOfSpanId must be a non-zero 16-character hex id/,
    );
    expect(() => resolveTraceAttributes({ approvalId: 42 as never })).toThrowError(
      /approvalId must be a UUID string/,
    );
    expect(() => resolveTraceAttributes({ approvalId: "not-a-uuid" })).toThrowError(
      /approvalId must be a UUID/,
    );
    expect(() => resolveTraceAttributes({ attempt: 0 })).toThrowError(
      /attempt must be an integer in 1\.\.65535/,
    );
    expect(() => resolveTraceAttributes({ maxAttempts: 1.5 })).toThrowError(
      /maxAttempts must be an integer in 1\.\.65535/,
    );
    expect(() =>
      assertTraceKindFields(
        "step",
        { ...DEFAULT_TRACE_ATTRIBUTES, retryOfSpanId: "2222222222222222" },
        "2222222222222222",
      ),
    ).toThrowError(/retryOfSpanId cannot be this span/);
  });

  it("normalizes an empty error string to no error and truncates long messages", () => {
    expect(normalizeSpanError("")).toBeNull();
    expect(normalizeSpanError("   ")).toBeNull();
    expect(normalizeSpanError({ type: "", message: "" })).toBeNull();
    expect(normalizeSpanError(new Error(""))).toEqual({ type: "Error", message: null });
    expect(normalizeSpanError("x".repeat(5000))?.message).toHaveLength(4000);
  });
});
