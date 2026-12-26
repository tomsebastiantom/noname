import { PERMISSIONS } from "@noname/auth";

/**
 * The workflow editor's affordance gates, derived from the same keys the server checks.
 *
 * The server has three separate capabilities here: `runtime:read` opens the workflow surface, `workflows:draft` edits
 * and saves a draft, and `runtime:define` publishes/starts/uses AI. The predicates below keep those independent — a
 * runtime:define session without the draft key may publish but not edit; a draft-only session may edit but sees no
 * publish/AI/start control; a read-only session sees neither. The server remains the authority; this only stops the
 * UI from rendering an action the route would refuse (D-019).
 */
export interface WorkflowAuthoringGate {
  /** Create/save a draft (`workflows:draft`). */
  canDraft: boolean;
  /** Publish, retire and start (`runtime:define`, human-only on the route). */
  canPublish: boolean;
  /** Read run history (`runtime:read`). */
  canReadRuns: boolean;
}

export function workflowAuthoringGate(permissions: Iterable<string>): WorkflowAuthoringGate {
  const granted = new Set(permissions);
  return {
    canDraft: granted.has(PERMISSIONS.WORKFLOWS_DRAFT),
    canPublish: granted.has(PERMISSIONS.RUNTIME_DEFINE),
    canReadRuns: granted.has(PERMISSIONS.RUNTIME_READ),
  };
}

export interface WorkflowEditorAffordances {
  /** Editable builder and name/trigger fields (`workflows:draft`). */
  canEditDraft: boolean;
  /** Save draft (`workflows:draft`). */
  canSaveDraft: boolean;
  /** Publish (`runtime:define`), deliberately independent of the draft key. */
  canPublish: boolean;
  /** AI proposal button/panel (`runtime:define`). */
  canShowAi: boolean;
  /** Run history panel (`runtime:read` and the publish capability, matching the existing admin surface). */
  canShowRunHistory: boolean;
  /** Start-run controls (`runtime:define`). */
  canShowStartRun: boolean;
  /** Copy-as-workflow (`workflows:draft`); available for generated workflows too. */
  canCopyAsWorkflow: boolean;
}

export function workflowEditorAffordances(
  gate: WorkflowAuthoringGate,
  generatedReadOnly: boolean,
): WorkflowEditorAffordances {
  const writable = !generatedReadOnly;
  return {
    canEditDraft: writable && gate.canDraft,
    canSaveDraft: writable && gate.canDraft,
    // Publish is a human `runtime:define` act, not a draft edit: it stays available when the session cannot edit.
    canPublish: writable && gate.canPublish,
    canShowAi: writable && gate.canPublish,
    canShowRunHistory: writable && gate.canReadRuns && gate.canPublish,
    canShowStartRun: writable && gate.canPublish,
    canCopyAsWorkflow: gate.canDraft,
  };
}

export interface WorkflowListAffordances {
  /** New workflow (`workflows:draft`). */
  canCreate: boolean;
  /** Copy a workflow as a new draft (`workflows:draft`). */
  canCopy: boolean;
  /** The run-history tab (`runtime:read`). */
  canViewRuns: boolean;
}

export function workflowListAffordances(gate: WorkflowAuthoringGate): WorkflowListAffordances {
  return {
    canCreate: gate.canDraft,
    canCopy: gate.canDraft,
    canViewRuns: gate.canReadRuns,
  };
}
