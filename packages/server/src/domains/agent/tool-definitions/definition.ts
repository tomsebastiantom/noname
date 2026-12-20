import type { z } from "zod";

/**
 * AR-C2a: a framework-neutral agent tool definition.
 *
 * The tool's identity, model-facing description, input schema, effect classification and handler
 * live here; no provider or agent framework type appears. The native loop consumes the definition
 * directly (through its own validated `LoopTool` adapter) and the Mastra fallback wraps the same
 * definition in its `createTool` adapter. There is one implementation per tool id.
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
   * `{allowed:false}` shape), exactly like the previous Mastra execute; unexpected failures throw
   * and the runtime turns them into a redacted model-visible tool error.
   */
  execute(args: unknown, options?: unknown): Promise<unknown>;
}

export function defineAgentTool(definition: AgentToolDefinition): AgentToolDefinition {
  return definition;
}
