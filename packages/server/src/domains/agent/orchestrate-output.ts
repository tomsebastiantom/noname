import { z } from "zod";
import type { AgentArtifact, AgentStepRecord, OrchestrateOutput } from "./types";

const agentStepRecordSchema = z.object({
  index: z.number().int().nonnegative(),
  tool: z.string().min(1),
  status: z.enum(["ok", "denied", "error"]),
  startedAt: z.string().min(1),
  durationMs: z.number().nonnegative(),
  inputSummary: z.string().optional(),
  outputSummary: z.string().optional(),
  documentIds: z.array(z.string()).optional(),
});

const agentArtifactSchema = z.object({
  kind: z.enum(["layout", "content", "insight", "aggregate_type"]),
  documentId: z.string().optional(),
  /** The proposal an artifact came from; set until apply produces a document (F1 review round). */
  draftId: z.string().optional(),
  label: z.string().min(1),
  revertSpec: z.record(z.string(), z.unknown()).optional(),
  liveEditorPatch: z.boolean().optional(),
});

export const orchestrateOutputSchema = z.object({
  summary: z.string(),
  steps: z.array(agentStepRecordSchema),
  artifacts: z.array(agentArtifactSchema),
  stoppedReason: z.enum([
    "completed",
    "max_steps",
    "error",
    "denied",
    "token_ceiling",
    // F4 §5.4: the per-agent action cap, a third stop beside the step limit and the token ceiling.
    "action_ceiling",
  ]),
});

export function parseOrchestrateOutput(value: unknown): OrchestrateOutput | null {
  const parsed = orchestrateOutputSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function assertOrchestrateOutput(value: unknown): OrchestrateOutput {
  return orchestrateOutputSchema.parse(value) as OrchestrateOutput;
}

export function emptyOrchestrateOutput(
  summary: string,
  stoppedReason: OrchestrateOutput["stoppedReason"] = "error",
): OrchestrateOutput {
  return {
    summary,
    steps: [] as AgentStepRecord[],
    artifacts: [] as AgentArtifact[],
    stoppedReason,
  };
}
