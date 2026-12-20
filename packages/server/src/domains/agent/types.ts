export interface AgentStepRecord {
  index: number;
  tool: string;
  status: "ok" | "denied" | "error";
  startedAt: string;
  durationMs: number;
  inputSummary?: string;
  outputSummary?: string;
  documentIds?: string[];
}

export interface AgentArtifact {
  kind: "layout" | "content" | "insight" | "aggregate_type";
  /**
   * The document the artifact became. Absent for a proposal: nothing is a document until apply produces it, so the
   * artifact carries `draftId` instead (F1 review round). Live-editor patches keep setting this.
   */
  documentId?: string;
  /** The proposed change this artifact came from, until it is applied. */
  draftId?: string;
  label: string;
  /** Pre-patch layout spec — used to undo on task reject. */
  revertSpec?: Record<string, unknown>;
  /** True when patch ran on the open editor (live canvas) — undo via reject, not approve gate. */
  liveEditorPatch?: boolean;
}

export interface OrchestrateOutput {
  summary: string;
  steps: AgentStepRecord[];
  artifacts: AgentArtifact[];
  stoppedReason:
    | "completed"
    | "max_steps"
    | "error"
    | "denied"
    | "token_ceiling"
    | "action_ceiling";
}
