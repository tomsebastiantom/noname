import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
} from "../../../kernel/errors/domain-error";
import type {
  CreateProvisioningInput,
  ProvisioningRecord,
  ProvisioningService,
  ProvisioningStore,
} from "./ports";
import type { ProvisioningSteps } from "./schema";

export type ProvisionerPort = {
  /** `created` is false when the org already existed — compensation must never retire a tenant that predates the run. */
  ensureOrg(name: string): Promise<{ orgId: string; created: boolean }>;
  /**
   * Retire an org this run created, when a later step fails (SRV-ID-08).
   *
   * Deactivation rather than deletion: ZITADEL's management API offers `_deactivate`, deletion is not always permitted, and a retired org can be recovered by an
   * operator who sees a failed provisioning row. That is the point — the finding is that a half-provisioned org stayed **live** with no way to take it back.
   */
  retireOrg(orgId: string): Promise<{ retired: boolean }>;
  ensureHumanAdmin(input: { orgId: string; email: string }): Promise<{ userId: string }>;
  ensurePlatformOperator(input: { orgId: string; email: string }): Promise<{ userId: string }>;
  deactivateEvalAccount(input: {
    orgId: string;
    accountName: string;
  }): Promise<{ deactivated: boolean }>;
  ensureProjectGrant(orgId: string, roleKeys: string[]): Promise<void>;
  ensureEvalAccount(input: {
    orgId: string;
    roleKey: string;
    accountName: string;
  }): Promise<{ userId: string }>;
};

export type DirectoryPort = {
  /** Moves the tenant out of the promotable set. */
  setStatus(orgId: string, status: "offboarding"): Promise<void>;
  list(): Promise<Array<{ orgId: string; slug: string }>>;
  /** Ensures the inventory row exists and sets its provisioning state. */
  upsert(input: {
    orgId: string;
    slug: string;
    provisioningState: "in_progress" | "ready";
  }): Promise<void>;
};

/**
 * Result of materializing the tenant-owned catalogue keys for an org.
 *
 * A tenant with no `home` cannot render the storefront, so provisioning fails when a required key is
 * missing. Product keys are never materialized: they resolve from the shared core.
 */
export type LayoutDefaultsResult = {
  created: string[];
  present: string[];
  conflicts: { key: string; status: string }[];
  missing: string[];
  productDocs: string[];
};

const now = () => new Date().toISOString();

/**
 * Drizzle wraps driver failures, and `Error.message` then holds the SQL text — which tells you a query ran, not why it
 * failed. The Postgres cause is one level down; include it so a provisioning failure is diagnosable from the API.
 */
function describeError(cause: unknown): string {
  if (!(cause instanceof Error)) return String(cause);
  const nested = (cause as { cause?: unknown }).cause;
  if (nested instanceof Error && nested.message && !cause.message.includes(nested.message)) {
    return `${cause.message} | ${nested.message}`;
  }
  return cause.message;
}

/**
 * Phase 1–2 of the provisioning RFC: one operation, recorded step by step.
 *
 * Step order matters. The directory row is written **first**, in `in_progress`, so a half-built tenant is never
 * wave-eligible; the IdP steps (phase 3) come after it for the same reason — the reverse order would leave an
 * identity with no inventory row and nobody to notice.
 */
export function createTenantProvisioningService(
  store: ProvisioningStore,
  directory: DirectoryPort,
  provisioner?: ProvisionerPort,
  /**
   * Hands a provisioning run to the queue.
   *
   * Without it the run happens in a detached promise: it dies with the process and a failed step is never retried.
   * Tests and one-off scripts can omit it; the app always passes it.
   */
  enqueue?: (orgId: string) => Promise<void>,
  recordCredential?: (input: {
    orgId: string;
    accountId: string;
    accountName: string;
    roleKey: string;
    action?: "created" | "revoked";
  }) => Promise<void>,
  /**
   * Materializes the tenant-owned catalogue keys (`home`) for a new org. Without it the layouts step is
   * recorded as `unknown` — the same honest treatment `eval_account` gets for rows written before this step.
   */
  ensureLayouts?: (orgId: string) => Promise<LayoutDefaultsResult>,
): ProvisioningService {
  async function markSteps(record: ProvisioningRecord, steps: ProvisioningSteps) {
    return store.update(record.orgId, { steps });
  }

  return {
    async start(input: CreateProvisioningInput) {
      // A tenant id only exists once the IdP has one: when the caller supplies a slug, the org comes first.
      let resolvedOrgId = input.orgId?.trim();
      if (!resolvedOrgId) {
        if (!provisioner)
          throw new ServiceUnavailableError(
            "no provisioner configured; cannot create the tenant org",
          );
        resolvedOrgId = (await provisioner.ensureOrg(input.slug)).orgId;
      }
      const request: CreateProvisioningInput = { ...input, orgId: resolvedOrgId };
      const existing =
        (await store.findByIdempotencyKey(input.idempotencyKey)) ??
        (await store.get(resolvedOrgId));
      const record = await store.create(request);
      if (record.state === "pending") {
        if (enqueue) {
          // The queue owns the run: it survives the request, and a failed step is retried rather than abandoned.
          await enqueue(record.orgId);
        } else {
          // No queue configured (tests, scripts): run inline, still recording every step.
          void runWithCompensation(record.orgId).catch(() => {});
        }
      }
      return { record, created: !existing };
    },

    get: (orgId) => store.get(orgId),

    /**
     * Give pre-existing tenants a provisioning record so the console has one shape for every tenant.
     * `eval_account: unknown` is deliberate: those accounts were created by hand or by the deleted script, and
     * claiming `done` would assert something we never observed.
     */
    /**
     * Offboard a tenant: stop it being promotable first, then take its credential away.
     *
     * Order matters. Marking the directory first means a wave running concurrently can no longer select the tenant,
     * so there is no window where the credential is gone but the tenant still looks promotable.
     */
    async offboard(orgId) {
      if (!provisioner)
        throw new ServiceUnavailableError(
          "no provisioner configured; cannot revoke tenant credentials",
        );
      const record = await store.get(orgId);
      if (!record) throw new NotFoundError("Tenant provisioning", orgId);

      await directory.setStatus(orgId, "offboarding");

      let steps: ProvisioningSteps = { ...record.steps, offboard: { status: "pending" } };
      await store.update(orgId, { steps });

      try {
        const accountName = `eval-runner-${orgId}`;
        const result = await provisioner.deactivateEvalAccount({ orgId, accountName });
        if (result.deactivated && recordCredential) {
          await recordCredential({
            orgId,
            accountId: accountName,
            accountName,
            roleKey: "eval_reader",
            action: "revoked",
          });
        }
        steps = { ...steps, offboard: { status: "done", at: now() } };
        return store.update(orgId, { steps });
      } catch (cause) {
        const message = describeError(cause);
        await store.update(orgId, {
          steps: { ...steps, offboard: { status: "failed", error: message, at: now() } },
          lastError: message,
        });
        throw cause;
      }
    },

    async backfill() {
      const tenants = await directory.list();
      let created = 0;
      for (const tenant of tenants) {
        if (await store.get(tenant.orgId)) continue;
        const key = `backfill:${tenant.orgId}`;
        const record = await store.create({
          orgId: tenant.orgId,
          slug: tenant.slug,
          idempotencyKey: key,
          requestedBy: "system",
        });
        // Another process may have created the row first; only the owner of the key records the state.
        if (record.idempotencyKey !== key) continue;
        await store.update(tenant.orgId, {
          state: "ready",
          steps: {
            directory: { status: "done", at: now() },
            eval_account: { status: "unknown" },
          },
          finishedAt: new Date(),
        });
        created += 1;
      }
      return { examined: tenants.length, created };
    },

    async invite(orgId, email) {
      if (!provisioner)
        throw new ServiceUnavailableError(
          "no provisioner configured; cannot invite a tenant admin",
        );
      const record = await store.get(orgId);
      if (!record) throw new NotFoundError("Tenant provisioning", orgId);
      const user = await provisioner.ensureHumanAdmin({ orgId, email });
      if (recordCredential) {
        await recordCredential({
          orgId,
          accountId: user.userId,
          accountName: email,
          roleKey: "ORG_OWNER",
        });
      }
      // Merged, not re-written: the invite is a second writer to `steps` (the queue's run is the first), and
      // writing back the snapshot this method read would erase whatever the run recorded in the meantime.
      return store.mergeStep(orgId, "invite", { status: "done", at: now() });
    },

    run: (orgId) => runWithCompensation(orgId),
  };

  /**
   * Run the steps, then take back whatever the run created if it escapes with an error.
   *
   * Both entry points (the queue and the inline path used by tests and scripts) go through here, so compensation cannot be missing from one of them.
   */
  async function runWithCompensation(orgId: string): Promise<ProvisioningRecord> {
    const state: RunState = { createdOrgId: null };
    try {
      return await run(orgId, state);
    } catch (cause) {
      if (state.createdOrgId) await retireCreatedOrg(orgId, state.createdOrgId);
      throw cause;
    }
  }

  /**
   * Take back an org this run created, when a later step failed.
   *
   * Deactivation, not deletion: ZITADEL's management API offers `_deactivate`, and a retired org is recoverable by an operator looking at the failed row. The finding
   * was that a half-provisioned org stayed live; leaving the row as the only trace, with the org still usable, is the state this removes.
   *
   * Best effort: the row already records why the run failed, and losing that to a compensation failure would be worse than a live org.
   */
  async function retireCreatedOrg(orgId: string, createdOrgId: string): Promise<void> {
    const record = await store.get(orgId);
    if (!record) return;
    try {
      const { retired } = (await provisioner?.retireOrg(createdOrgId)) ?? { retired: false };
      if (retired) {
        await store.update(orgId, {
          lastError: `${record.lastError ?? "provisioning failed"}; retired the org this run created`,
        });
      }
    } catch (cause) {
      await store.update(orgId, {
        lastError: `${record.lastError ?? "provisioning failed"}; retiring the org it created also failed: ${describeError(cause)}`,
      });
    }
  }

  /** What a run created, so a failed run can take it back (SRV-ID-08). */
  type RunState = { createdOrgId: string | null };

  async function run(orgId: string, state: RunState): Promise<ProvisioningRecord> {
    // Compensation state (SRV-ID-08): an org created by this run, retired if a later step fails. Null when the org already existed.
    state.createdOrgId = null;
    let record = await store.get(orgId);
    if (!record) throw new NotFoundError("Tenant provisioning", orgId);

    record = await store.update(orgId, {
      state: "in_progress",
      attempts: record.attempts + 1,
      lastError: null,
    });

    // Step: directory -------------------------------------------------------
    try {
      await directory.upsert({
        orgId: record.orgId,
        slug: slugFromRecord(record),
        provisioningState: "in_progress",
      });
      record = await markSteps(record, {
        ...record.steps,
        directory: { status: "done", at: now() },
      });
    } catch (cause) {
      const message = describeError(cause);
      await store.update(orgId, {
        state: "failed",
        lastError: message,
        steps: { ...record.steps, directory: { status: "failed", error: message, at: now() } },
        finishedAt: new Date(),
      });
      throw cause;
    }

    // Step: identity (ZITADEL org + project grant) ---------------------------
    if (provisioner) {
      try {
        const org = await provisioner.ensureOrg(slugFromRecord(record));
        if (org.created) state.createdOrgId = org.orgId;
        // The tenant's identity is the record's org id. If the IdP resolved a different org, granting its id would put
        // the eval credential on someone else's tenant, and "a failed row that does not describe reality" is worse than
        // a failed row that says why (SRV-ID-08).
        if (org.orgId !== record.orgId) {
          throw new ConflictError(
            `the IdP resolved slug "${slugFromRecord(record)}" to org ${org.orgId}, but this provisioning record is for org ${record.orgId}`,
          );
        }
        await provisioner.ensureProjectGrant(record.orgId, ["eval_reader"]);
        record = await markSteps(record, {
          ...record.steps,
          identity: { status: "done", at: now() },
        });
      } catch (cause) {
        const message = describeError(cause);
        await store.update(orgId, {
          state: "failed",
          lastError: message,
          steps: { ...record.steps, identity: { status: "failed", error: message, at: now() } },
          finishedAt: new Date(),
        });
        throw cause;
      }

      // Step: eval account --------------------------------------------------
      try {
        const account = await provisioner.ensureEvalAccount({
          orgId,
          roleKey: "eval_reader",
          accountName: `eval-runner-${orgId}`,
        });
        // Record the credential in the **tenant's** audit stream (decision P3): the tenant should be able to see
        // that an eval credential was created for them, and who created it.
        if (recordCredential) {
          await recordCredential({
            orgId,
            accountId: account.userId,
            accountName: `eval-runner-${orgId}`,
            roleKey: "eval_reader",
          });
        }
        record = await markSteps(record, {
          ...record.steps,
          eval_account: { status: "done", at: now() },
        });
      } catch (cause) {
        const message = describeError(cause);
        await store.update(orgId, {
          state: "failed",
          lastError: message,
          steps: { ...record.steps, eval_account: { status: "failed", error: message, at: now() } },
          finishedAt: new Date(),
        });
        throw cause;
      }
    }

    // Step: tenant-owned layouts --------------------------------------------
    // Only tenant-owned keys are materialized (`home`). Product keys — admin shell/panels, login,
    // no_access — resolve from the shared core and are never written into a new org.
    if (ensureLayouts) {
      try {
        const report = await ensureLayouts(orgId);
        const problem = report.missing.length > 0 || report.conflicts.length > 0;
        const error = problem
          ? `layout defaults incomplete: missing=[${report.missing.join(", ")}] conflicts=[${report.conflicts
              .map((conflict) => `${conflict.key}:${conflict.status}`)
              .join(", ")}]`
          : undefined;
        record = await markSteps(record, {
          ...record.steps,
          layouts: { status: problem ? "failed" : "done", at: now(), error, detail: report },
        });
        if (problem) throw new Error(error);
      } catch (cause) {
        const message = describeError(cause);
        await store.update(orgId, {
          state: "failed",
          lastError: message,
          steps: { ...record.steps, layouts: { status: "failed", error: message, at: now() } },
          finishedAt: new Date(),
        });
        throw cause;
      }
    } else {
      record = await markSteps(record, { ...record.steps, layouts: { status: "unknown" } });
    }

    // Step: done ------------------------------------------------------------
    await directory.upsert({
      orgId: record.orgId,
      slug: slugFromRecord(record),
      provisioningState: "ready",
    });
    return store.update(orgId, {
      state: "ready",
      steps: { ...record.steps, directory: { status: "done", at: now() } },
      lastError: null,
      finishedAt: new Date(),
    });
  }
}

/** Stored slug wins; the legacy parse exists only for rows written before the column did. */
function slugFromRecord(record: ProvisioningRecord): string {
  if (record.slug) return record.slug;
  const [slug] = record.idempotencyKey.split(":");
  return slug || record.orgId;
}
