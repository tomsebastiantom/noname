import { DomainError } from "../../kernel/errors/domain-error";

/**
 * Marker for a tool failure that must fail the RUN closed rather than becoming a model-visible
 * `tool_execution_failed` error.
 *
 * Ordinary tool errors (bad model output, a refused proposal, an invalid argument) stay
 * model-visible so the loop can recover. I/O/accounting/policy failures inside a tool-called model
 * call — a typed `llm` refusal (allowlist, revoked key, Vault outage, limit), a per-attempt admission
 * failure, or a failed `llm_usage` write — must never be swallowed: losing a usage row or letting a
 * run complete after a policy refusal is exactly the hole this marker closes (review round 1 P1-3).
 *
 * The loop catches this marker in `executeToolCall`, unwraps a typed `DomainError` cause so the run
 * fails with the original `LLM_*` code (or the accounting code), and `failFill` records it on the
 * run error.
 */
export class AgentRunFatalError extends Error {
  constructor(
    public readonly cause: unknown,
    public readonly code: string = "run_fatal",
    message?: string,
  ) {
    super(
      message ??
        (cause instanceof Error && cause.message ? cause.message : "A fatal tool-side run error"),
    );
    this.name = "AgentRunFatalError";
  }
}

export function isAgentRunFatalError(cause: unknown): cause is AgentRunFatalError {
  return cause instanceof AgentRunFatalError;
}

/**
 * Wrap a failure from a tool-called model/generation path. A typed `DomainError` keeps its own code
 * as the marker code (the loop unwraps it for the run error); any other failure is an I/O/accounting
 * failure and also fails the run closed unless the caller explicitly passes `ordinary`.
 */
export function fatalFromToolError(
  cause: unknown,
  options: { code?: string; message?: string } = {},
): AgentRunFatalError {
  if (isAgentRunFatalError(cause)) return cause;
  const code =
    options.code ?? (cause instanceof DomainError ? cause.code : "tool_generation_failed");
  return new AgentRunFatalError(cause, code, options.message);
}
