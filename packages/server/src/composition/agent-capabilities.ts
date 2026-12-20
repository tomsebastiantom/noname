import type { AgentCapabilityRuntime } from "../domains/agent/capabilities/runtime";
import { capabilityRunContextFromRow } from "../domains/agent/capabilities/runtime";
import {
  type CapabilityCallAudit,
  type CapabilityIdempotencyStore,
  createCapabilityIdempotencyStore,
  createEvidenceCapabilityAudit,
} from "../domains/capabilities";
import type { EvidenceService } from "../domains/evidence/ports";
import { checkRunCapability, getRunRef } from "../domains/run-tree";
import type { Database } from "../drizzle";

/**
 * AR-B2 composition for the internal agent capability seam.
 *
 * One factory creates the capability idempotency store and audit sink so the HTTP route, the MCP
 * endpoint and the agent tools share one implementation (F3), and builds the agent-side runtime
 * with the same authority read and extension gate. The stored `run_refs` row is the only source
 * of the actor/run context; a missing row resolves to `null` and the adapter refuses
 * (`capability_runtime_unavailable`/`run_authority_unavailable`) rather than executing a handler.
 */
export interface AgentCapabilityWiring {
  idempotency: CapabilityIdempotencyStore;
  audit: CapabilityCallAudit;
  agent: AgentCapabilityRuntime;
}

export function createAgentCapabilityWiring(
  db: Database,
  evidence: Pick<EvidenceService, "audit">,
  isExtensionInstalled: (orgId: string, extension: string) => Promise<boolean>,
): AgentCapabilityWiring {
  const idempotency = createCapabilityIdempotencyStore(db);
  const audit = createEvidenceCapabilityAudit((event) => evidence.audit(event));
  return {
    idempotency,
    audit,
    agent: {
      runAuthority: (request) => checkRunCapability(db, request),
      idempotency,
      isExtensionInstalled,
      audit,
      resolveRun: async ({ orgId, taskId }) => {
        const row = await getRunRef(db, orgId, taskId);
        return row ? capabilityRunContextFromRow(row) : null;
      },
    },
  };
}
