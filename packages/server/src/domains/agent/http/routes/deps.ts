import type { CursorCodec } from "../../../../kernel/http/pagination";
import type { TraceStore } from "../../../traces";
import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import type { AgentDraftService } from "../../draft/service";
import type { AgentKillSwitchService } from "../../kill-switch/service";
import type { AgentService, AgentTaskStorage } from "../../ports";
import type { AgentRegistryService } from "../../registry-service";
import type { LayoutPatchRevertDeps } from "../../revert-layout-patch";
import type { AgentBudgetPolicy, ResolvedAgentPolicy } from "../../spend";

export interface AgentRouteDeps {
  service: AgentService;
  registry?: AgentRegistryService;
  registryStorage?: AgentRegistryStorage;
  layoutPatchRevert?: LayoutPatchRevertDeps;
  /** Tool approvals for a run (SRV-EX-08). */
  taskStorage: AgentTaskStorage;
  /** The tenant's spend policy, for the console's numbers (SRV-EX-09). */
  budget?: {
    policy(orgId: string): Promise<AgentBudgetPolicy>;
    /**
     * F4 §5.4: the effective per-type policy. The budget route returns it so the console and the guard cannot disagree
     * about what one agent's ceiling is (the reason `spend.ts` exists at all).
     */
    agentPolicies?(orgId: string): Promise<Record<string, ResolvedAgentPolicy>>;
  };
  /** The period clock; tests fix it. */
  now?: () => Date;
  /** AR-T1: optional E1 trace store; approval spans are emitted only when composition wires it. */
  traces?: TraceStore;
  /** F1: the review/apply surface. */
  drafts?: AgentDraftService;
  /** F2: the operator's stop surface. */
  killSwitches?: AgentKillSwitchService;
  /** Shared opaque cursor codec; absent resolves the env-configured codec lazily. */
  cursorCodec?: CursorCodec;
}
