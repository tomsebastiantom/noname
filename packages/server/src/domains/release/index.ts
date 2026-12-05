import type { EvidenceService } from "../evidence/ports";
import { createChannelService } from "./channel-service";
import { createEnvironmentService } from "./environment-service";
import {
  createPromotionGate,
  createReleaseGateService,
  type DifferentialExecutor,
  type ReleaseGateService,
  type ReleasePromotionGate,
} from "./gate-service";
import { createReleaseRoutes } from "./http/api";
import type { ApprovalHook } from "./pointer-service";
import { createReleasePointerService } from "./pointer-service";
import type {
  ChannelService,
  ChannelStore,
  EnvironmentService,
  EnvironmentStore,
  PointerStore,
  ReleaseDTO,
  ReleasePointerService,
  ReleaseRetention,
  ReleaseService,
  ReleaseStore,
} from "./ports";
import { createReleaseRetention } from "./retention";
import { createReleaseService } from "./service";

export {
  detectGateChanges,
  type GateChange,
  type GateChangeReason,
  type GateChangeStatus,
  type GatePlan,
  type GateSkip,
  gateSkipKey,
  gateSpecHash,
  RELEASE_GATES,
  type ReleaseChangeClass,
  type ReleaseGateKey,
  type ReleaseGateSpec,
  releaseUnitOf,
} from "./change-detection";
export { createChannelService } from "./channel-service";
export {
  DIFFERENTIAL_FAMILY_GATE,
  DIFFERENTIAL_LIMITS,
  type DiffClassification,
  type DiffCounts,
  type DiffDifference,
  type DifferentialCheckStatus,
  type DifferentialDerivationOptions,
  type DifferentialEvidence,
  type DifferentialOutcome,
  type DifferentialPlanView,
  type DiffField,
  type DiffSample,
  type DiffSummary,
  deriveDifferentialOutcomes,
  differentialFailureCheckIds,
  executableGateKeys,
  MIN_DIFF_SAMPLES,
  parseStoredDifferential,
  validateDifferentialEvidence,
} from "./differential";
export { createEnvironmentService } from "./environment-service";
export {
  createPromotionGate,
  createReleaseGateService,
  type DifferentialExecutor,
  type DifferentialExecutorInput,
  type GateAcknowledgement,
  type GateAcknowledgementInput,
  type GateEvaluation,
  type GateEvaluationInput,
  type GateEvaluationRow,
  type GateResultInput,
  type GateRunInput,
  type PromotionGateOptions,
  RELEASE_GATE_ACKNOWLEDGEMENT_TYPE,
  RELEASE_GATE_DECISION_TYPE,
  type ReleaseGateService,
  type ReleasePromotionGate,
} from "./gate-service";
export {
  changeOutcomes,
  deriveReleaseDecision,
  type GateOutcome,
  type GateOutcomeStatus,
  type ReleaseGateCounts,
  type ReleaseGateDecision,
  type ReleaseGateVerdict,
  type ReleaseGateVerdictReason,
  worstOutcomeForGate,
} from "./gate-verdict";
export type { ApprovalHook } from "./pointer-service";
export { createReleasePointerService } from "./pointer-service";
export type {
  ChannelService,
  ChannelStore,
  ClientBundleRef,
  CreateReleaseInput,
  EnvironmentService,
  EnvironmentStore,
  PointerStore,
  ReleaseArtifact,
  ReleaseArtifactInput,
  ReleaseArtifactKind,
  ReleaseChannelDTO,
  ReleaseDTO,
  ReleaseEnvironmentDTO,
  ReleasePointerService,
  ReleaseRetention,
  ReleaseService,
  ReleaseState,
  ReleaseStore,
  TenantReleasePointerDTO,
} from "./ports";
export { createReleaseRetention } from "./retention";
export { createReleaseService } from "./service";

export function createReleaseDomain(deps: {
  evidence?: EvidenceService;
  /** All four stores are built by the composition root (`bootstrap.ts`). */
  storage: ReleaseStore;
  channelStore: ChannelStore;
  environmentStore: EnvironmentStore;
  pointerStore: PointerStore;
  /**
   * Writes the build attestation for a release as it becomes `ready`. Supplying it is what makes
   * "a ready release always has a record" enforceable rather than aspirational.
   */
  attest?: (release: ReleaseDTO) => Promise<unknown>;
  /** Writes the approval attestation for a promotion or ring move, before the pointer changes. */
  approve?: ApprovalHook;
  /** Tenant inventory lookup: a wave may only name a tenant the directory knows and does not exclude. */
  selectability?: (
    orgId: string,
  ) => Promise<import("../tenant-registry/ports").TenantSelectability>;
  /** Per-tenant gate verdict: a tenant whose own verification did not pass is never eligible. */
  verdict?: (input: { orgId: string; checksVersion?: string | null }) => Promise<{
    status: "pass" | "block" | "unverified" | "missing";
    reason?: string;
  }>;
  /**
   * The check runner behind the differential run (RFC §4/§9/§10). Supplying it is what turns `POST
   * /:id/differential` without a posted evidence envelope into an execution instead of a plan; the gate itself
   * never runs a browser, a migration or a cluster probe.
   */
  differential?: DifferentialExecutor;
}) {
  const storage = deps.storage;
  const service: ReleaseService = createReleaseService(storage, {
    ...(deps.attest ? { attest: deps.attest } : {}),
  });
  const channelStore = deps.channelStore;
  /**
   * Gate decisions need Evidence and nothing else, so the domain builds the service from the dependency it already
   * receives: no composition-root edit, and no second source of truth for what a skip means.
   */
  const gate: ReleaseGateService = createReleaseGateService(deps.evidence, deps.differential);
  /**
   * Every promotion path consults the release's latest recorded decision: the tenant pointer, the channel ring and
   * the server selector. Built here from the same gate service so a blocked decision cannot be cited by one path
   * and ignored by another.
   */
  const promotionGate: ReleasePromotionGate = createPromotionGate(gate, {
    // A platform release with no decision is refused; a tenant release's missing decision is not a block.
    platformOrgId: process.env.PLATFORM_ORG_ID?.trim() || null,
  });
  const channels: ChannelService = createChannelService(
    channelStore,
    service,
    deps.evidence,
    deps.approve,
    promotionGate,
  );
  const environments: EnvironmentService = createEnvironmentService(
    deps.environmentStore,
    service,
    deps.evidence,
    promotionGate,
  );
  const pointer: ReleasePointerService = createReleasePointerService(
    deps.pointerStore,
    channelStore,
    service,
    deps.evidence,
    deps.approve,
    promotionGate,
  );
  const retention: ReleaseRetention = createReleaseRetention(
    storage,
    deps.environmentStore,
    deps.pointerStore,
    channelStore,
  );
  return {
    storage,
    service,
    channels,
    environments,
    pointer,
    retention,
    gate,
    routes: createReleaseRoutes(service, environments, channels, pointer, retention, gate, {
      ...(deps.selectability ? { selectability: deps.selectability } : {}),
      ...(deps.verdict ? { verdict: deps.verdict } : {}),
    }),
  };
}
