import type { CapabilityRegistry } from "../capabilities";
import type { EvidenceService } from "../evidence/ports";
import type { TenantCatalogService } from "../tenant/ports";
import { createEvalRoutes } from "./http/api";
import type { EvalResultStore, EvalRoleContext } from "./ports";
import { startEvalWorker } from "./worker";

export type { EvalGateResult } from "@noname/eval";
export type { EvalGateDecision, EvalGateInput } from "./gate";
export { recordGateDecision } from "./gate";
export type { EvalJobData } from "./job";
export type { EvalResultStore, EvalRoleContext } from "./ports";

export function createEvalDomain(deps: {
  capabilities: CapabilityRegistry;
  tenants: Pick<TenantCatalogService, "getManifest">;
  evidence: EvidenceService;
  listRoles?: (orgId: string) => Promise<EvalRoleContext | null>;
  /** Constructed by the composition root; the domain never builds its own (audit F5). */
  results: EvalResultStore;
  /** The vertical's machine definitions, from the composition root's manifest (VER-04). */
  machineDefinitions: Parameters<typeof startEvalWorker>[0]["machineDefinitions"];
}) {
  return {
    routes: createEvalRoutes(deps),
    worker: startEvalWorker({
      evidence: deps.evidence,
      results: deps.results,
      machineDefinitions: deps.machineDefinitions,
    }),
  };
}
