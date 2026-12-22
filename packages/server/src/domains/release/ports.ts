import type { CursorPage } from "@noname/contracts";
import type { GateSkip, ReleaseGateKey } from "./change-detection";
import type { DifferentialEvidence } from "./differential";
import type {
  ReleaseChannelListPage,
  ReleaseEnvironmentListPage,
  ReleaseListPage,
} from "./pagination";

export type ReleaseState = "building" | "ready" | "retired";

export type ReleaseArtifactKind =
  | "client_bundle"
  | "server_image"
  | "worker_image"
  | "migration_set"
  | "config";

export type ReleaseArtifactInput = {
  kind: ReleaseArtifactKind;
  ref: string;
  digest: string;
};

export type ReleaseArtifact = ReleaseArtifactInput & {
  id: string;
  releaseId: string;
  createdAt: Date;
};

export type ReleaseDTO = {
  id: string;
  orgId: string;
  platformVersion: string;
  checksVersion: string;
  state: ReleaseState;
  /** D16 explicit contract step: true allows a destructive migration set at promotion. */
  contractRelease: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  artifacts: ReleaseArtifact[];
};

export type CreateReleaseInput = {
  platformVersion: string;
  checksVersion: string;
  artifacts: ReleaseArtifactInput[];
  /** D16 explicit contract step; only the explicit `true` permits destructive DDL. */
  contractRelease: boolean;
};

export interface ReleaseStore {
  create(orgId: string, input: CreateReleaseInput, createdBy: string): Promise<ReleaseDTO>;
  findById(orgId: string, id: string): Promise<ReleaseDTO | null>;
  /** Platform lookup: a release may be owned by the platform org while a tenant points at it. */
  findByIdAnyOrg(id: string): Promise<ReleaseDTO | null>;
  list(orgId: string): Promise<ReleaseDTO[]>;
  /**
   * Keyset page ordered by `createdAt DESC, id DESC`, returning at most `limit + 1` rows with
   * the exact microsecond cursor timestamp the service positions the next page from.
   */
  listPage(orgId: string, page: ReleaseListPage): Promise<ReleasePageRow[]>;
  updateState(orgId: string, id: string, state: ReleaseState): Promise<ReleaseDTO>;
  /** Deletes the given releases (artifacts cascade) and returns the ids actually removed. */
  delete(orgId: string, ids: string[]): Promise<string[]>;
}

export interface ReleaseService {
  create(orgId: string, input: CreateReleaseInput, createdBy: string): Promise<ReleaseDTO>;
  get(orgId: string, id: string): Promise<ReleaseDTO>;
  /** Lookup by id across orgs, for platform operations only. */
  getAnyOrg(id: string): Promise<ReleaseDTO>;
  list(orgId: string): Promise<ReleaseDTO[]>;
  listPage(orgId: string, page: ReleaseListPage): Promise<CursorPage<ReleaseDTO>>;
  markReady(orgId: string, id: string): Promise<ReleaseDTO>;
}

export type ReleaseEnvironmentDTO = {
  id: string;
  orgId: string;
  name: string;
  activeReleaseId: string | null;
  previousReleaseId: string | null;
  updatedBy: string;
  updatedAt: Date;
};

export interface EnvironmentStore {
  get(orgId: string, name: string): Promise<ReleaseEnvironmentDTO | null>;
  list(orgId: string): Promise<ReleaseEnvironmentDTO[]>;
  listPage(orgId: string, page: ReleaseEnvironmentListPage): Promise<ReleaseEnvironmentDTO[]>;
  setActive(
    orgId: string,
    name: string,
    activeReleaseId: string,
    previousReleaseId: string | null,
    updatedBy: string,
  ): Promise<ReleaseEnvironmentDTO>;
}

export interface EnvironmentService {
  preview(orgId: string, releaseId: string, actor: string): Promise<ReleaseEnvironmentDTO>;
  activate(
    orgId: string,
    releaseId: string,
    environment: string,
    actor: string,
  ): Promise<ReleaseEnvironmentDTO>;
  rollback(orgId: string, environment: string, actor: string): Promise<ReleaseEnvironmentDTO>;
  list(orgId: string): Promise<ReleaseEnvironmentDTO[]>;
  listPage(
    orgId: string,
    page: ReleaseEnvironmentListPage,
  ): Promise<CursorPage<ReleaseEnvironmentDTO>>;
}

export type TenantReleasePointerDTO = {
  orgId: string;
  releaseId: string;
  /** Owning org of `releaseId` — the platform org for a wave release, else the tenant. */
  releaseOrgId: string;
  previousReleaseId: string | null;
  previousReleaseOrgId: string | null;
  /** D3 ring; when set it wins over releaseId on catalog reads. */
  channel: string | null;
  updatedBy: string;
  updatedAt: Date;
};

export type ClientBundleRef = {
  releaseId: string;
  url: string;
  hash: string;
  version: string;
  /** The release's platform version — what `bootstrap.platform.version` reports. */
  platformVersion: string;
};

/**
 * One pointer write. The release ids and their owning orgs travel together by construction, so a caller
 * cannot write a pointer whose ownership disagrees with the release it references.
 */
export type PointerWrite = {
  orgId: string;
  releaseId: string;
  releaseOrgId: string;
  previousReleaseId: string | null;
  previousReleaseOrgId: string | null;
  updatedBy: string;
  channel?: string | null;
};

export interface PointerStore {
  get(orgId: string): Promise<TenantReleasePointerDTO | null>;
  set(input: PointerWrite): Promise<TenantReleasePointerDTO>;
}

export type ReleaseChannelDTO = {
  id: string;
  orgId: string;
  channel: string;
  releaseId: string;
  previousReleaseId: string | null;
  updatedBy: string;
  updatedAt: Date;
};

export interface ChannelStore {
  get(orgId: string, channel: string): Promise<ReleaseChannelDTO | null>;
  list(orgId: string): Promise<ReleaseChannelDTO[]>;
  listPage(orgId: string, page: ReleaseChannelListPage): Promise<ReleaseChannelDTO[]>;
  set(
    orgId: string,
    channel: string,
    releaseId: string,
    previousReleaseId: string | null,
    updatedBy: string,
  ): Promise<ReleaseChannelDTO>;
}

export interface ChannelService {
  list(orgId: string): Promise<ReleaseChannelDTO[]>;
  listPage(orgId: string, page: ReleaseChannelListPage): Promise<CursorPage<ReleaseChannelDTO>>;
  get(orgId: string, channel: string): Promise<ReleaseChannelDTO>;
  activate(
    orgId: string,
    channel: string,
    releaseId: string,
    actor: string,
  ): Promise<ReleaseChannelDTO>;
  rollback(orgId: string, channel: string, actor: string): Promise<ReleaseChannelDTO>;
}

/** A release row plus the store's exact microsecond position key. */
export type ReleasePageRow = ReleaseDTO & { cursorCreatedAt: string };

export interface ReleasePointerService {
  get(orgId: string): Promise<TenantReleasePointerDTO | null>;
  /**
   * `platformOrgId` is set only by a platform wave: the release is then owned by that org and resolved across
   * orgs. Omit it for a tenant promote, which must reference the tenant's own release.
   */
  promote(
    orgId: string,
    releaseId: string,
    actor: string,
    options?: { platformOrgId?: string; actorType?: "user" | "system" | "service" },
  ): Promise<TenantReleasePointerDTO>;
  rollback(orgId: string, actor: string): Promise<TenantReleasePointerDTO>;
  /** Put the tenant in a channel ring; the channel must exist. */
  assignChannel(orgId: string, channel: string, actor: string): Promise<TenantReleasePointerDTO>;
  /** Leave the ring and pin to the pointer's current release. */
  clearChannel(orgId: string, actor: string): Promise<TenantReleasePointerDTO>;
  /** Null means “no pointer or no client bundle” — the catalog then keeps its stored manifest. */
  clientBundle(orgId: string): Promise<ClientBundleRef | null>;
}

export interface ReleaseRetention {
  /** Keep the newest `keep` releases plus anything currently pointed at or active/previous. */
  prune(orgId: string, keep?: number): Promise<{ deleted: string[] }>;
}

/**
 * A differential executor: the seam that actually runs the checks the plan requires.
 *
 * The gate does not run browsers, migrations or a cluster probe itself (RFC §5 rule 5: "the gate is not the
 * checks"). It hands the runner exactly the gates that must run - required, and with no skip key - and folds what
 * comes back. A runner is wired by the composition root; without one, a run is a plan, not an execution.
 */
export type DifferentialExecutorInput = {
  readonly candidate: ReleaseDTO;
  readonly control: ReleaseDTO | null;
  /** Only gates that must run: required and with no skip key. A skipped gate is never sent here. */
  readonly gates: readonly ReleaseGateKey[];
  /** The skips the plan decided, so a runner can record reuse instead of re-running them. */
  readonly skips: readonly GateSkip[];
};

export type DifferentialExecutor = (
  input: DifferentialExecutorInput,
) => Promise<DifferentialEvidence>;

/**
 * The promotion gate: consults a release's recorded gate decisions before a move.
 *
 * Returns the decision that certified the move (or null when the release has no decisions and is not a platform
 * release), so the caller can cite its evidence id in the approval row.
 */
export type ReleasePromotionGate = (input: {
  readonly releaseOrgId: string;
  readonly releaseId: string;
}) => Promise<{ readonly evidenceId: string | null } | null>;
