import type { CursorCodec } from "../../../../kernel/http/pagination";
import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import type { AgentDraftService } from "../../draft/service";
import type { AgentKillSwitchService } from "../../kill-switch/service";
import type { AgentService, AgentTaskStorage } from "../../ports";
import type { AgentRegistryService } from "../../registry-service";
import type { LayoutPatchRevertDeps } from "../../revert-layout-patch";
import type { AgentBudgetPolicy, ResolvedAgentPolicy } from "../../spend";
import type { AgentTaskTerminalContext } from "../../worker";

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
  /** F1: the review/apply surface. */
  drafts?: AgentDraftService;
  /** F2: the operator's stop surface. */
  killSwitches?: AgentKillSwitchService;
  /** Shared opaque cursor codec; absent resolves the env-configured codec lazily. */
  cursorCodec?: CursorCodec;
  /** AR-D1: wake a parked workflow parent after this route terminalizes an agent child. */
  onTaskTerminal?: (ctx: AgentTaskTerminalContext) => Promise<void>;
}
