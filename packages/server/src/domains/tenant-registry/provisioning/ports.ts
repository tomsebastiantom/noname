import type { ProvisioningState, ProvisioningStepState, ProvisioningSteps } from "./schema";

export type ProvisioningRecord = {
  orgId: string;
  /** The tenant slug as stored when provisioning started. */
  slug: string;
  /** The explicit site default carried into the `site_locale` step; null on legacy/backfilled rows. */
  defaultLocale: string | null;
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

/**
 * The invited human's IdP id from the `invite` step detail (`{userId, email}`).
 *
 * The provisioner writes the id when the invite completes; the calling invite path reads it back from the
 * returned record to issue the set-password link (`provisioning.invite` itself stays code/mail-free, RFC D6).
 * One reader for the provisioning route and the signup owner adapter so the detail shape cannot drift.
 */
export function invitedUserId(record: Pick<ProvisioningRecord, "steps">): string | undefined {
  const detail = record.steps.invite?.detail as { userId?: unknown } | undefined;
  return typeof detail?.userId === "string" ? detail.userId : undefined;
}

export type CreateProvisioningInput = {
  /** Omitted → the ZITADEL org is created from the slug and becomes the tenant id. */
  orgId?: string;
  slug: string;
  /**
   * The explicit public-site default. Required by `start` for new creation (validated before any org
   * is ensured); optional in the store input only because backfill/legacy rows predate the column.
   */
  defaultLocale?: string;
  idempotencyKey: string;
  requestedBy: string;
};

/**
 * Sends the Noname-branded first-admin set-password email for a platform-created tenant (RFC D5–D7).
 *
 * The invite (the ACTIVE `ORG_OWNER` human and its roles) is the authoritative effect; the link is a ZITADEL
 * `returnCode` URL built by the injected auth issuer after the roles succeed. Best-effort by contract: a mail
 * transport or enqueue failure reports `queued: false` and never loses the tenant or the account.
 * `queued: true` means the transport accepted the message for delivery — the relay can still fail afterwards.
 */
export type ProvisioningInviteMailer = {
  sendFirstAdminSetPassword(input: {
    orgId: string;
    to: string;
    slug: string;
    /** The `/login?userID=…&code=…&orgID=…&redirect=%2Fadmin` link built by the auth issuer. */
    url: string;
    userId: string;
  }): Promise<{ queued: boolean }>;
};

export type ProvisioningStore = {
  create(input: CreateProvisioningInput): Promise<ProvisioningRecord>;
  get(orgId: string): Promise<ProvisioningRecord | null>;
  findByIdempotencyKey(key: string): Promise<ProvisioningRecord | null>;
  /**
   * `steps` replaces the whole map. **The service never uses it**: a run holds a snapshot taken before it started
   * working, and writing that snapshot back erases whatever another writer merged in the meantime (the G3 defect:
   * `ready` with no `invite` step). It exists for callers that own the entire map by construction (a repair or a
   * test building a state), never for a read-modify-write over a snapshot.
   */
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
  /**
   * Merge several step keys in one statement (`steps || patch`); keys not named here are left alone.
   *
   * This is the only write a run performs on the map, including its terminal `ready` write and every failure
   * branch: the run's snapshot predates any step another writer merged, so a whole-map write drops it.
   */
  mergeSteps(orgId: string, steps: ProvisioningSteps): Promise<ProvisioningRecord>;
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
