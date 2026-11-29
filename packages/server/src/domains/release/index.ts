import type { EvidenceService } from "../evidence/ports";
import { createChannelService } from "./channel-service";
import { createEnvironmentService } from "./environment-service";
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

export { createChannelService } from "./channel-service";
export { createEnvironmentService } from "./environment-service";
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
}) {
  const storage = deps.storage;
  const service: ReleaseService = createReleaseService(storage, {
    ...(deps.attest ? { attest: deps.attest } : {}),
  });
  const channelStore = deps.channelStore;
  const channels: ChannelService = createChannelService(
    channelStore,
    service,
    deps.evidence,
    deps.approve,
  );
  const environments: EnvironmentService = createEnvironmentService(
    deps.environmentStore,
    service,
    deps.evidence,
  );
  const pointer: ReleasePointerService = createReleasePointerService(
    deps.pointerStore,
    channelStore,
    service,
    deps.evidence,
    deps.approve,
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
    routes: createReleaseRoutes(service, environments, channels, pointer, retention, {
      ...(deps.selectability ? { selectability: deps.selectability } : {}),
      ...(deps.verdict ? { verdict: deps.verdict } : {}),
    }),
  };
}
