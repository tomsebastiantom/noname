import type { AgentTaskStorage, ApprovalParkInput } from "./ports";
import type { AgentBudgetPolicy } from "./spend";
import type { AgentToolDeps } from "./tool-deps";

/**
 * AR-C1 layering: the run-lifecycle ports the agent executor shares (approval gate, spend
 * policy, approval parking). Kept framework-neutral so the native executor never imports an
 * adapter module for its dependency type.
 */
export interface AgentExecutorLifecycleDeps extends AgentToolDeps {
  /**
   * AR-AA1 durable resume claim: the owning execution atomically claims the resolved request
   * (consumed_at) and executes its persisted calls. Absent means no resume state exists.
   */
  approvals?: Pick<AgentTaskStorage, "claimApprovalResume">;
  /** The tenant's spend policy, so the per-run ceiling is the tenant's own (SRV-EX-09). */
  budget?: {
    policy(orgId: string): Promise<AgentBudgetPolicy>;
    /** Tokens the org spent since an instant; the step hook asks this rather than caching a total (SRV-EX-09). */
    spendSince?(orgId: string, since: Date): Promise<number>;
  };
  /** Parking a run that is waiting for a human decision, and the resume that follows (SRV-EX-08). */
  taskStatus?: {
    parkForApproval(orgId: string, taskId: string, park: ApprovalParkInput): Promise<boolean>;
  };
}
