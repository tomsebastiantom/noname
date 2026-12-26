import { PERMISSIONS } from "@noname/auth";

/**
 * The workflow editor's affordance gates, derived from the same keys the server checks.
 *
 * A session may hold `workflows:draft` without `runtime:define`: it can open the editor and save drafts, but the
 * publish button, AI generation, start/run panel and token management stay hidden. The server is still the authority;
 * this only stops the UI from rendering an action the route would refuse (D-019).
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
