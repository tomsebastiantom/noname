import { describe, expect, it } from "vitest";
import { DomainError } from "../../kernel/errors/domain-error";
import { completionOutcome, failureOutcome } from "./worker";

describe("AR-C1 worker outcome mapping", () => {
  it("carries the native stop cause into the completion outcome", () => {
    expect(completionOutcome({ stoppedReason: "completed", stopCause: "model_finished" })).toEqual({
      status: "completed",
      code: "completed",
      stoppedReason: "model_finished",
    });
    expect(completionOutcome({ stoppedReason: "max_steps", stopCause: "max_steps" })).toMatchObject(
      { status: "completed", code: "max_steps", stoppedReason: "max_steps" },
    );
    expect(
      completionOutcome({ stoppedReason: "action_ceiling", stopCause: "stop_condition" }),
    ).toMatchObject({
      status: "completed",
      code: "action_ceiling",
      stoppedReason: "stop_condition",
    });
    // A non-tool-limit stop_condition must not be reported as completed.
    expect(
      completionOutcome({ stoppedReason: "completed", stopCause: "stop_condition" }),
    ).toMatchObject({ status: "failed", code: "failed", stoppedReason: "stop_condition" });
    expect(
      completionOutcome({ stoppedReason: "token_ceiling", stopCause: "budget_exhausted" }),
    ).toMatchObject({
      status: "completed",
      code: "budget_exhausted",
      stoppedReason: "budget_exhausted",
    });
  });

  it("keeps the legacy stoppedReason mapping when there is no stopCause", () => {
    expect(completionOutcome({ stoppedReason: "completed" })).toEqual({
      status: "completed",
      code: "completed",
      stoppedReason: "completed",
    });
    expect(completionOutcome({ stoppedReason: "token_ceiling" })).toMatchObject({
      status: "completed",
      code: "budget_exhausted",
    });
  });

  it("carries invalid_output/failed/blocked/stopped stop causes into failure outcomes", () => {
    expect(
      failureOutcome(
        new DomainError("bad output", "AGENT_INVALID_OUTPUT", 500, { stopCause: "invalid_output" }),
        "bad output",
      ),
    ).toMatchObject({
      status: "failed",
      code: "failed",
      stoppedReason: "invalid_output",
    });
    expect(
      failureOutcome(
        new DomainError("blocked", "AGENT_BLOCKED", 409, { stopCause: "stop_condition" }),
        "blocked",
      ),
    ).toMatchObject({
      status: "failed",
      code: "failed",
      stoppedReason: "stop_condition",
    });
    expect(
      failureOutcome(
        new DomainError("stopped", "AGENT_STOPPED", 409, { stopCause: "stop_condition" }),
        "stopped",
      ),
    ).toMatchObject({ status: "failed", code: "failed", stoppedReason: "stop_condition" });
    expect(
      failureOutcome(
        new DomainError("failed", "AGENT_RUN_FAILED", 500, { stopCause: "failed" }),
        "failed",
      ),
    ).toMatchObject({ status: "failed", code: "failed", stoppedReason: "failed" });
    expect(
      failureOutcome(
        new DomainError("killed", "AGENT_KILLED", 409, { stopCause: "cancelled" }),
        "killed",
      ),
    ).toMatchObject({ status: "failed", code: "killed", stoppedReason: "cancelled" });
    expect(
      failureOutcome(
        new DomainError("budget", "VALIDATION_ERROR", 400, {
          field: "budget",
          stopCause: "budget_exhausted",
        }),
        "budget",
      ),
    ).toMatchObject({
      status: "failed",
      code: "budget_exhausted",
      stoppedReason: "budget_exhausted",
    });
  });
});
