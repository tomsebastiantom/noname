import type { z } from "zod";

/**
 * AR-C2a: a framework-neutral agent tool definition.
 *
 * The tool's identity, model-facing description, input schema, effect classification and handler
 * live here; no provider or agent framework type appears. The native loop consumes the definition
 * directly (through its own validated `LoopTool` adapter) and any framework adapter wraps the
 * same definition. There is one implementation per tool id.
 */
export type AgentToolEffect = "read" | "propose" | "apply";

export interface AgentToolDefinition {
  /** The catalogue/guard tool id (`readAnalytics`, `generateLayoutDraft`, ...). */
  id: string;
  description: string;
  inputSchema: z.ZodType;
  /** `read` may run in parallel with other reads; `propose`/`apply` make a batch sequential. */
  effect: AgentToolEffect;
  /**
   * Execute with already-validated arguments. Refusals are returned as data (the read tools'
   * `{allowed:false}` shape), exactly like the previous tool execute; unexpected failures throw
   * and the runtime turns them into a redacted model-visible tool error.
   */
  execute(args: unknown, options?: unknown): Promise<unknown>;
}

export function defineAgentTool(definition: AgentToolDefinition): AgentToolDefinition {
  return definition;
}

/** Bounded model-visible summary of a Zod validation failure (shared by tool adapters). */
export function formatIssueMessage(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`)
    .join("; ")
    .slice(0, 1000);
}
