import type { CapabilityRegistry } from "../capabilities/registry";
import type { EvidenceService } from "../evidence/ports";
import type { TenantCatalogService } from "../tenant/ports";
import { createEvalRoutes, type EvalRoleContext } from "./api";
import type { EvalResultStore } from "./ports";
import { startEvalWorker } from "./worker";

export type { EvalRoleContext } from "./api";
export type { EvalGateDecision, EvalGateInput, EvalGateResult } from "./gate";
export { recordGateDecision } from "./gate";
export type { EvalJobData } from "./job";
export type { EvalResultStore } from "./ports";

export function createEvalDomain(deps: {
  capabilities: CapabilityRegistry;
  tenants: Pick<TenantCatalogService, "getManifest">;
  evidence: EvidenceService;
  listRoles?: (orgId: string) => Promise<EvalRoleContext | null>;
  /** Constructed by the composition root; the domain never builds its own (audit F5). */
  results: EvalResultStore;
}) {
  return {
    routes: createEvalRoutes(deps),
    worker: startEvalWorker({ evidence: deps.evidence, results: deps.results }),
  };
}
