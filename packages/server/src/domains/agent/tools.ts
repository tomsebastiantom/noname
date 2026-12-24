import type { AgentDraftProposal } from "./draft/ports";

export interface AgentToolResult {
  output: Record<string, unknown>;
  model: string;
  tokens: number;
  /**
   * Attribution of the winning provider attempt (LLM RFC §6.4). Optional so legacy/unit executors
   * that never call a model need not invent it; a run that called a model reports provider, credential
   * and funding so the task row records who paid.
   */
  providerId?: string | null;
  credentialId?: string | null;
  funding?: "platform" | "tenant" | null;
}

/** The sink a generation tool reports a proposed change to; the worker persists it as an `agent_drafts` row. */
export type AgentDraftSink = (proposal: AgentDraftProposal) => Promise<{ id: string }>;

export interface AgentExecuteOptions {
  onProgress?: (output: Record<string, unknown>) => Promise<void>;
  /** AR-D1: re-read the task row at a step boundary; a cancelled/timed-out run must stop. */
  isCancelled?: () => Promise<boolean>;
  /**
   * Report an agent-authored change as a draft (F1).
   *
   * Absent means "no way to record a proposal", and the generation tools then refuse to write live state. That is
   * the point: a draft-only tool must not fall back to the human write path just because its sink is missing.
   */
  onDraft?: AgentDraftSink;
}

export interface AgentExecutor {
  /**
   * The task types this executor can handle. The composite routes on this declaration instead of matching a type literal, so an executor that
   * gains a type does not require the router to learn its name (SRV-EX-02).
   */
  handles(type: string): boolean;
  execute(
    orgId: string,
    type: string,
    prompt: string,
    input: Record<string, unknown>,
    options?: AgentExecuteOptions,
  ): Promise<AgentToolResult>;
}

export interface AgentTool {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  execute(params: Record<string, unknown>): Promise<unknown>;
}

export function defineTools(getExecutor: () => AgentExecutor): Record<string, AgentTool> {
  const exec = () => getExecutor();
  return {
    generateLayout: {
      name: "generateLayout",
      description: "Generate a json-render layout JSON spec from a prompt",
      schema: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "Description of the layout to generate" },
        },
        required: ["prompt"],
      },
      async execute(params) {
        return exec().execute("", "generate_layout", params.prompt as string, params);
      },
    },
    generateContent: {
      name: "generateContent",
      description: "Generate content entries from a prompt",
      schema: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "Description of the content to generate" },
        },
        required: ["prompt"],
      },
      async execute(params) {
        return exec().execute("", "generate_content", params.prompt as string, params);
      },
    },
    generateAggregateType: {
      name: "generateAggregateType",
      description:
        "Generate an aggregate definition draft from a description (translated to a workflow document before it can run)",
      schema: {
        type: "object",
        properties: {
          prompt: {
            type: "string",
            description: "Description of the aggregate workflow to generate",
          },
        },
        required: ["prompt"],
      },
      async execute(params) {
        return exec().execute("", "generate_aggregate_type", params.prompt as string, params);
      },
    },
    analyzeAnalytics: {
      name: "analyzeAnalytics",
      description: "Analyze analytics data and return insights",
      schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to analyze" },
        },
        required: ["query"],
      },
      async execute(params) {
        return exec().execute("", "analyze_analytics", params.query as string, params);
      },
    },
  };
}
