import type { DocumentStorage } from "../../../../kernel/documents/ports";
import type { CursorCodec } from "../../../../kernel/http/pagination";
import type { TraceStore } from "../../../traces";
import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import type { AgentDraftService } from "../../draft/service";
import type { AgentKillSwitchService } from "../../kill-switch/service";
import type { AgentPagePublisher } from "../../page-publish";
import type { AgentService, AgentTaskStorage } from "../../ports";
import type { AgentRegistryService } from "../../registry-service";
import type { LayoutPatchRevertDeps } from "../../revert-layout-patch";
import type { AgentReviewRequestedHook } from "../../review-notify";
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
  /** One-action page publication from the run's applied layout/content drafts. */
  pagePublisher?: AgentPagePublisher;
  /** Tenant settings, for the review surface's page-locale readiness projection. */
  tenantSettings?: {
    get(orgId: string): Promise<{ defaultLocale?: string } | null>;
  };
  /** Document lookup for validating a targeted editor run's existing layout. */
  documentAccess?: Pick<DocumentStorage, "findDocumentById">;
  /**
   * Evidence audit sink for approval decisions and draft review/apply attribution. Optional in
   * tests; the route stays functional without it (the row is the system of record).
   */
  audit?: (input: {
    orgId: string;
    action: string;
    actorType: "human" | "agent" | "service";
    subjectType: string;
    subjectId: string;
    actorId?: string;
    reason?: string;
    idempotencyKey?: string;
    metadata?: Record<string, unknown>;
  }) => Promise<unknown>;
  /** AR-AA-NOTIFY: reviewer notification after a committed request-review. */
  onReviewRequested?: AgentReviewRequestedHook;
  /** F2: the operator's stop surface. */
  killSwitches?: AgentKillSwitchService;
  /** Shared opaque cursor codec; absent resolves the env-configured codec lazily. */
  cursorCodec?: CursorCodec;
}
