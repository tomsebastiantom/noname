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
  /**
   * Retire a published version (`runtime:define`). Generated workflows are published by the state-machine compile, but
   * their published versions remain retirable by a human with the capability, so this is independent of `writable`.
   */
  canRetire: boolean;
  /** AI proposal button/panel: generation needs `runtime:define`, but applying mutates the draft (`workflows:draft`). */
  canShowAi: boolean;
  /** Run history panel (`runtime:read`; the same capability the run-list route and the list page need). */
  canShowRunHistory: boolean;
  /** Start-run controls (`runtime:define`). */
  canShowStartRun: boolean;
  /** Resume/Cancel controls on a run (`runtime:define`; the writer route's requirement, not the read gate). */
  canManageRuns: boolean;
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
    // Retirement is allowed for generated workflows too (server retire has no provenance restriction).
    canRetire: gate.canPublish,
    // Applying an AI proposal changes the local drafting state, so showing the panel requires both capabilities.
    canShowAi: writable && gate.canPublish && gate.canDraft,
    canShowRunHistory: writable && gate.canReadRuns,
    canShowStartRun: writable && gate.canPublish,
    canManageRuns: gate.canPublish,
    canCopyAsWorkflow: gate.canDraft,
  };
}

export interface WorkflowHistoryAffordances {
  /** Restore a version into the working draft (`workflows:draft`; saveDraft is the write). */
  canRestore: boolean;
  /** Copy a version into a new workflow (`workflows:draft`). */
  canCopy: boolean;
  /** Retire a published version (`runtime:define`). */
  canRetire: boolean;
}

/** The Version-history tab actions, derived from the editor's affordances (not a second permission model). */
export function workflowHistoryAffordances(
  affordances: WorkflowEditorAffordances,
): WorkflowHistoryAffordances {
  return {
    canRestore: affordances.canEditDraft,
    canCopy: affordances.canCopyAsWorkflow,
    canRetire: affordances.canRetire,
  };
}

export interface WorkflowListAffordances {
  /** New workflow (`workflows:draft`). */
  canCreate: boolean;
  /** Copy a workflow as a new draft (`workflows:draft`). */
  canCopy: boolean;
  /** The run-history tab (`runtime:read`). */
  canViewRuns: boolean;
  /** Resume/Cancel within the run view (`runtime:define`). */
  canManageRuns: boolean;
}

export function workflowListAffordances(gate: WorkflowAuthoringGate): WorkflowListAffordances {
  return {
    canCreate: gate.canDraft,
    canCopy: gate.canDraft,
    canViewRuns: gate.canReadRuns,
    canManageRuns: gate.canPublish,
  };
}
