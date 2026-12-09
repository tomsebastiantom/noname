import type { ProvisioningState, ProvisioningStepState, ProvisioningSteps } from "./schema";

export type ProvisioningRecord = {
  orgId: string;
  /** The tenant slug as stored when provisioning started. */
  slug: string;
  idempotencyKey: string;
  state: ProvisioningState;
  steps: ProvisioningSteps;
  requestedBy: string;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
};

export type CreateProvisioningInput = {
  /** Omitted → the ZITADEL org is created from the slug and becomes the tenant id. */
  orgId?: string;
  slug: string;
  idempotencyKey: string;
  requestedBy: string;
  /** Optional steps requested by the caller; today only the directory step is implemented. */
  seed?: boolean;
};

export type ProvisioningStore = {
  create(input: CreateProvisioningInput): Promise<ProvisioningRecord>;
  get(orgId: string): Promise<ProvisioningRecord | null>;
  findByIdempotencyKey(key: string): Promise<ProvisioningRecord | null>;
  update(
    orgId: string,
    patch: {
      state?: ProvisioningState;
      steps?: ProvisioningSteps;
      attempts?: number;
      lastError?: string | null;
      finishedAt?: Date | null;
    },
  ): Promise<ProvisioningRecord>;
  /**
   * Merge **one** step into the record's step map, atomically.
   *
   * `update` replaces the whole map, so a caller that read the record earlier writes back a stale copy and drops
   * whatever another writer added in between. That was real: the owner invite (a separate operator/signup action,
   * `invite`) could erase the queue's freshly written `layouts` step and vice versa. `jsonb ||` merges keys in one
   * statement, so the two writers compose instead of clobbering.
   */
  mergeStep(
    orgId: string,
    key: keyof ProvisioningSteps,
    step: ProvisioningStepState,
  ): Promise<ProvisioningRecord>;
};

export type ProvisioningService = {
  /** Idempotent: the same key (or an existing tenant) returns the existing record. */
  /** `created=false` means an existing record was returned (idempotent replay). */
  start(input: CreateProvisioningInput): Promise<{ record: ProvisioningRecord; created: boolean }>;
  get(orgId: string): Promise<ProvisioningRecord | null>;
  /** Runs the steps for one record. Separated so tests and a retry path can call it directly. */
  run(orgId: string): Promise<ProvisioningRecord>;
  /** Invites the first human admin into an already-provisioned tenant org. */
  invite(orgId: string, email: string): Promise<ProvisioningRecord>;
  /** Revokes a tenant's credentials and removes it from the promotable set. */
  offboard(orgId: string): Promise<ProvisioningRecord>;
  /** Creates a record for every tenant that predates provisioning. */
  backfill(): Promise<{ examined: number; created: number }>;
};
