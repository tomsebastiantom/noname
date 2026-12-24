import type { AgentTaskStorage, ApprovalParkInput } from "./ports";
import type { AgentToolDeps } from "./tool-deps";

/**
 * AR-C1 layering: the run-lifecycle ports the agent executor shares (approval gate, approval
 * parking, LLM admission/usage seams). Kept framework-neutral so the native executor never imports an
 * adapter module for its dependency type.
 */
export interface AgentExecutorLifecycleDeps extends AgentToolDeps {
  /**
   * AR-AA1 durable resume claim: the owning execution atomically claims the resolved request
   * (consumed_at) and executes its persisted calls. Absent means no resume state exists.
   */
  approvals?: Pick<AgentTaskStorage, "claimApprovalResume">;
  /** Parking a run that is waiting for a human decision, and the resume that follows (SRV-EX-08). */
  taskStatus?: {
    parkForApproval(orgId: string, taskId: string, park: ApprovalParkInput): Promise<boolean>;
  };
}
