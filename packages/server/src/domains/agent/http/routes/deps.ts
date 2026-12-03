import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import type { AgentService, AgentTaskStorage } from "../../ports";
import type { AgentRegistryService } from "../../registry-service";
import type { LayoutPatchRevertDeps } from "../../revert-layout-patch";
import type { AgentBudgetPolicy } from "../../spend";

export interface AgentRouteDeps {
  service: AgentService;
  registry?: AgentRegistryService;
  registryStorage?: AgentRegistryStorage;
  layoutPatchRevert?: LayoutPatchRevertDeps;
  /** Tool approvals for a run (SRV-EX-08). */
  taskStorage: AgentTaskStorage;
  /** The tenant's spend policy, for the console's numbers (SRV-EX-09). */
  budget?: { policy(orgId: string): Promise<AgentBudgetPolicy> };
  /** The period clock; tests fix it. */
  now?: () => Date;
}
