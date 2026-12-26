import { FIRST_ADMIN_ROLE_KEYS, tenantProjectRoleKeys } from "@noname/auth";
import { canonicalSiteLocale } from "@noname/documents";
import { ALL_VERTICAL_MANIFESTS } from "@noname/verticals/manifests";
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../kernel/errors/domain-error";
import type {
  NotificationTemplateDefaultsReport,
  NotificationTemplatesEnsurerPort,
} from "./notification-templates";
import type {
  CreateProvisioningInput,
  ProvisioningRecord,
  ProvisioningService,
  ProvisioningStore,
} from "./ports";
import type { ProvisioningSteps } from "./schema";

/**
 * The tenant project-role catalog (B1/D3): every tenant-grantable project role on the tenant project.
 *
 * `@noname/auth` owns the rule (`tenantProjectRoleKeys`: `PLATFORM_ROLES` + supplied vertical keys +
 * `eval_reader`, platform-only roles excluded) but cannot import `@noname/verticals` (verticals depends on
 * auth → package cycle). The vertical manifests stay the one definition of vertical role keys, so the
 * composition happens here, next to the provisioning code that uses it. `scripts/init/zitadel-oidc.ts`
 * composes the same helper with the same manifests; a guard test asserts both equal the RFC §7.1 catalog.
 */
export const TENANT_PROJECT_ROLE_KEYS: readonly string[] = tenantProjectRoleKeys(
  ALL_VERTICAL_MANIFESTS.flatMap((manifest) => Object.keys(manifest.roles)),
);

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
  /**
   * First-admin human only (B1/D1/D9): search by email in the org; absent → create **ACTIVE** with a
   * random bootstrap password and a verified email; existing ACTIVE → reuse; any other state (notably
   * `USER_STATE_INITIAL`) → typed refusal naming the state and the repair command. Never deletes or
   * recreates a user in the request path.
   */
  ensureActiveHumanAdmin(input: { orgId: string; email: string }): Promise<{ userId: string }>;
  /**
   * First tenant admin (B1/D1/D4/D9): ensure the ACTIVE human, add `ORG_OWNER`, and assign the first-admin
   * project roles unioned with any project roles the user already holds. The caller ensures the tenant
   * project grant carries the catalog first.
   */
  ensureFirstAdmin(input: { orgId: string; email: string }): Promise<{ userId: string }>;
  /**
   * Platform operator invite path — deliberately separate (RFC §4 non-goal): it keeps the existing
   * INITIAL human + `ORG_OWNER` + `platform_operator` grant flow; it is not the tenant first-admin path.
   */
  ensurePlatformOperator(input: { orgId: string; email: string }): Promise<{ userId: string }>;
  deactivateEvalAccount(input: {
    orgId: string;
    accountName: string;
  }): Promise<{ deactivated: boolean }>;
  /**
   * Create the tenant project grant with `roleKeys`, or union those roles into an existing grant, then
   * verify readback. Never drops an existing role, never creates a duplicate grant.
   */
  ensureProjectGrant(orgId: string, roleKeys: readonly string[]): Promise<void>;
  ensureEvalAccount(input: {
    orgId: string;
    roleKey: string;
    accountName: string;
  }): Promise<{ userId: string }>;
};

export type DirectoryPort = {
  /** Moves the tenant out of the promotable set. */
  setStatus(orgId: string, status: "offboarding"): Promise<void>;
  /** One directory page, ordered by slug; the store defaults to 500 rows when paging is omitted. */
  list(filter?: { limit?: number; offset?: number; afterSlug?: string }): Promise<
    Array<{
      orgId: string;
      slug: string;
      status?: string;
      isPlatform?: boolean;
    }>
  >;
  /** Ensures the inventory row exists and sets its provisioning state. */
  upsert(input: {
    orgId: string;
    slug: string;
    provisioningState: "in_progress" | "ready";
  }): Promise<void>;
};

/**
 * Walk every directory tenant in stable pages. `TenantDirectoryStore.list` defaults to 500 rows and
 * has no implicit continuation; a repair/backfill that calls it once silently skips every later tenant.
 * `ORDER BY slug` is stable while the directory is unchanged; a tenant inserted or removed during the
 * walk can shift offsets, so callers must be idempotent and rerunnable (repair/backfill are).
 */
export async function listAllTenants(
  directory: Pick<DirectoryPort, "list">,
  pageSize = 500,
): Promise<
  Array<{
    orgId: string;
    slug: string;
    status?: string;
    isPlatform?: boolean;
  }>
> {
  const all: Array<{
    orgId: string;
    slug: string;
    status?: string;
    isPlatform?: boolean;
  }> = [];
  let offset = 0;
  for (;;) {
    const page = await directory.list({ limit: pageSize, offset });
    all.push(...page);
    if (page.length < pageSize) return all;
    offset += page.length;
  }
}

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

/** What the `site_locale` step wrote or found: the default, the public slug, and whether it initialized the default. */
export type SiteLocaleInitialization = {
  defaultLocale: string;
  /** True when this call wrote the initial default; false when an explicit default already existed. */
  initialized: boolean;
  /** The tenant's stored public slug after the step; a ready tenant without one is unresolvable. */
  slug: string | null;
};

/** Input to the `site_locale` step: the record's carried default (null on legacy rows) and its slug. */
export type SiteLocaleInitializationInput = {
  defaultLocale: string | null;
  slug: string | null;
};

/**
 * Ensures the tenant has its public slug and an explicit site default before it becomes ready.
 *
 * Receives `null` for a legacy/backfilled record with no stored default: the implementation succeeds
 * only when an explicit default already exists in tenant settings, otherwise it fails the run.
 * Writes the slug in the same settings upsert when the settings document has none (new tenants and
 * missing-slug repair); never overwrites an existing slug or a configured default.
 */
export type SiteLocaleInitializerPort = (
  orgId: string,
  input: SiteLocaleInitializationInput,
) => Promise<SiteLocaleInitialization>;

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
  /**
   * Writes the explicit site default before the directory becomes `ready`. Required for a run to
   * reach ready: a new tenant must never become servable without an explicit default.
   */
  initializeSiteLocale?: SiteLocaleInitializerPort,
  /**
   * Ensures the shared `notification_email` content type and published `welcome` template (D-034).
   * Runs after `site_locale` because publishing selects the tenant's enabled locales. Without it the
   * step is recorded `unknown` (legacy/test compositions); the production composition requires it.
   */
  ensureNotificationTemplates?: NotificationTemplatesEnsurerPort,
): ProvisioningService {
  /**
   * Write step keys into the record without touching the ones this call does not name.
   *
   * A run reads the record once at the top and then works for seconds against an external IdP; another writer —
   * `invite` is the live one — can merge a key inside that window. Writing back the run's snapshot (the whole `steps`
   * map) therefore erases a step the run never touched: that was the G3 defect, a `ready` tenant whose
   * `tenant_provisioning.steps` had no `invite` key. `mergeSteps` is one `steps || patch` statement, so the writers
   * compose; `update` stays for the columns that are not the map.
   */
  function mergeSteps(record: ProvisioningRecord, steps: ProvisioningSteps) {
    return store.mergeSteps(record.orgId, steps);
  }

  /**
   * Record a failed step, then the run's failure.
   *
   * Step first: the map is the explanation, so it must be on the row before the row says `failed`. Both writes are
   * per-key/column — never a whole-map replace — so a step merged by another writer in the meantime survives.
   */
  async function failRun(record: ProvisioningRecord, steps: ProvisioningSteps, message: string) {
    await mergeSteps(record, steps);
    return store.update(record.orgId, {
      state: "failed",
      lastError: message,
      finishedAt: new Date(),
    });
  }

  return {
    async start(input: CreateProvisioningInput) {
      // Validate the site default before ensuring the org: an invalid choice must never create an
      // orphan IdP org (or a record) that a retry would then have to explain.
      const defaultLocale = canonicalSiteLocale(input.defaultLocale);
      if (!defaultLocale) {
        throw new ValidationError(
          "defaultLocale",
          "a supported site default language is required to create a tenant",
        );
      }
      // A tenant id only exists once the IdP has one: when the caller supplies a slug, the org comes first.
      let resolvedOrgId = input.orgId?.trim();
      if (!resolvedOrgId) {
        if (!provisioner)
          throw new ServiceUnavailableError(
            "no provisioner configured; cannot create the tenant org",
          );
        resolvedOrgId = (await provisioner.ensureOrg(input.slug)).orgId;
      }
      const request: CreateProvisioningInput = { ...input, orgId: resolvedOrgId, defaultLocale };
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

      // Merged per key, like every other step write: offboarding is a second writer to the map too, and the snapshot
      // this method read can be older than a run's last step.
      await store.mergeSteps(orgId, { offboard: { status: "pending" } });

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
        return store.mergeSteps(orgId, { offboard: { status: "done", at: now() } });
      } catch (cause) {
        const message = describeError(cause);
        await store.mergeSteps(orgId, {
          offboard: { status: "failed", error: message, at: now() },
        });
        await store.update(orgId, { lastError: message });
        throw cause;
      }
    },

    async backfill() {
      const tenants = await listAllTenants(directory);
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
        // Merged, not written as a map: `steps` is a multi-writer column and this method's snapshot is older than
        // whatever another writer may have put there.
        await store.mergeSteps(tenant.orgId, {
          directory: { status: "done", at: now() },
          eval_account: { status: "unknown" },
          site_locale: { status: "unknown" },
          notification_templates: { status: "unknown" },
        });
        await store.update(tenant.orgId, {
          state: "ready",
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
      try {
        // D6: ensure the tenant project grant carries the full catalog FIRST. The async `identity` run may
        // not have finished when create-with-invitee calls `invite`, and ZITADEL rejects any project-role
        // grant whose role is absent from the tenant's project grant (`Errors.Project.Role.NotFound`).
        // Granting the catalog here also fixes staff project-role grants on a fresh tenant.
        await provisioner.ensureProjectGrant(orgId, TENANT_PROJECT_ROLE_KEYS);
        // Human → ORG_OWNER → first-admin project roles (union with any existing roles), inside the adapter.
        const user = await provisioner.ensureFirstAdmin({ orgId, email });
        if (recordCredential) {
          // Record ORG_OWNER and every first-admin project role: `ORG_OWNER` alone grants no app permissions
          // (RFC §7.3), and the credential audit must name the roles that actually carry them.
          for (const roleKey of ["ORG_OWNER", ...FIRST_ADMIN_ROLE_KEYS]) {
            await recordCredential({
              orgId,
              accountId: user.userId,
              accountName: email,
              roleKey,
            });
          }
        }
        // Merged, not re-written: the invite is a second writer to `steps` (the queue's run is the first), and
        // writing back the snapshot this method read would erase whatever the run recorded in the meantime.
        return store.mergeStep(orgId, "invite", {
          status: "done",
          at: now(),
          detail: { userId: user.userId, email },
        });
      } catch (cause) {
        // Record the failure for the console/signup retry path, then rethrow so the caller knows the
        // invite did not complete. The tenant itself is never rolled back for an invite failure.
        const message = describeError(cause);
        await store.mergeStep(orgId, "invite", { status: "failed", error: message, at: now() });
        await store.update(orgId, { lastError: message });
        throw cause;
      }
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
    const initial = await store.get(orgId);
    if (!initial) throw new NotFoundError("Tenant provisioning", orgId);

    const record = await store.update(orgId, {
      state: "in_progress",
      attempts: initial.attempts + 1,
      lastError: null,
    });

    // Step: directory -------------------------------------------------------
    try {
      await directory.upsert({
        orgId: record.orgId,
        slug: slugFromRecord(record),
        provisioningState: "in_progress",
      });
      await mergeSteps(record, { directory: { status: "done", at: now() } });
    } catch (cause) {
      const message = describeError(cause);
      await failRun(
        record,
        { directory: { status: "failed", error: message, at: now() } },
        message,
      );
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
        // The full tenant catalog, not just `eval_reader` (B1/D3): the tenant's project grant is what lets
        // any staff project role be assigned to a user in this org.
        await provisioner.ensureProjectGrant(record.orgId, TENANT_PROJECT_ROLE_KEYS);
        await mergeSteps(record, { identity: { status: "done", at: now() } });
      } catch (cause) {
        const message = describeError(cause);
        await failRun(
          record,
          { identity: { status: "failed", error: message, at: now() } },
          message,
        );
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
        await mergeSteps(record, { eval_account: { status: "done", at: now() } });
      } catch (cause) {
        const message = describeError(cause);
        await failRun(
          record,
          { eval_account: { status: "failed", error: message, at: now() } },
          message,
        );
        throw cause;
      }
    }

    // Step: tenant-owned layouts --------------------------------------------
    // Only tenant-owned keys are materialized (`home`). Product keys — admin shell/panels, login,
    // no_access — resolve from the shared core and are never written into a new org.
    if (ensureLayouts) {
      let layoutReport: LayoutDefaultsResult | undefined;
      try {
        const report = await ensureLayouts(orgId);
        layoutReport = report;
        const problem = report.missing.length > 0 || report.conflicts.length > 0;
        const error = problem
          ? `layout defaults incomplete: missing=[${report.missing.join(", ")}] conflicts=[${report.conflicts
              .map((conflict) => `${conflict.key}:${conflict.status}`)
              .join(", ")}]`
          : undefined;
        if (problem) {
          throw new DomainError(
            error ?? "layout defaults incomplete",
            "PROVISIONING_DEFAULTS_INCOMPLETE",
            500,
          );
        }
        await mergeSteps(record, {
          layouts: { status: "done", at: now(), detail: report },
        });
      } catch (cause) {
        const message = describeError(cause);
        await failRun(
          record,
          {
            layouts: {
              status: "failed",
              error: message,
              at: now(),
              ...(layoutReport ? { detail: layoutReport } : {}),
            },
          },
          message,
        );
        throw cause;
      }
    } else {
      await mergeSteps(record, { layouts: { status: "unknown" } });
    }

    // Step: public slug + explicit site default ------------------------------
    // Before the directory/record become ready: a tenant is resolvable only when its settings hold
    // the slug, and served only with an explicit default (an implicit `en-US` is never synthesized).
    // Both are written in the same settings upsert. A legacy record with no stored default succeeds
    // only when an explicit one is already configured; otherwise the run fails closed.
    try {
      if (!initializeSiteLocale) {
        throw new ServiceUnavailableError(
          "no site locale initializer configured; cannot make a tenant ready without an explicit default",
        );
      }
      const initialized = await initializeSiteLocale(orgId, {
        defaultLocale: record.defaultLocale,
        slug: slugFromRecord(record),
      });
      await mergeSteps(record, {
        site_locale: {
          status: "done",
          at: now(),
          detail: {
            defaultLocale: initialized.defaultLocale,
            initialized: initialized.initialized,
            slug: initialized.slug,
          },
        },
      });
    } catch (cause) {
      const message = describeError(cause);
      await failRun(
        record,
        { site_locale: { status: "failed", error: message, at: now() } },
        message,
      );
      throw cause;
    }

    // Step: notification template defaults ----------------------------------
    // After site_locale: publishing a template selects the tenant's enabled locales (the explicit
    // default written above), and a fresh tenant must have a published welcome before it is ready.
    // The ensurer is ensure-only: an existing published/edited welcome is never overwritten.
    if (ensureNotificationTemplates) {
      let templateReport: NotificationTemplateDefaultsReport | undefined;
      try {
        const report = await ensureNotificationTemplates(orgId);
        templateReport = report;
        const problem = report.missing.length > 0 || report.conflicts.length > 0;
        const error = problem
          ? `notification templates incomplete: missing=[${report.missing.join(", ")}] conflicts=[${report.conflicts.join(", ")}]`
          : undefined;
        if (problem) {
          throw new DomainError(
            error ?? "notification templates incomplete",
            "PROVISIONING_DEFAULTS_INCOMPLETE",
            500,
          );
        }
        await mergeSteps(record, {
          notification_templates: {
            status: "done",
            at: now(),
            detail: report,
          },
        });
      } catch (cause) {
        const message = describeError(cause);
        await failRun(
          record,
          {
            notification_templates: {
              status: "failed",
              error: message,
              at: now(),
              ...(templateReport ? { detail: templateReport } : {}),
            },
          },
          message,
        );
        throw cause;
      }
    } else {
      await mergeSteps(record, { notification_templates: { status: "unknown" } });
    }

    // Step: done ------------------------------------------------------------
    await directory.upsert({
      orgId: record.orgId,
      slug: slugFromRecord(record),
      provisioningState: "ready",
    });
    // The terminal write: the step and the state are separate writes, each naming only what it owns. The map is
    // merged (`directory` only), so a step another writer merged while this run worked — `invite` — survives the
    // run going `ready`. This line was the G3 defect: it wrote `{ ...record.steps, directory }`, the run's stale map.
    await mergeSteps(record, { directory: { status: "done", at: now() } });
    return store.update(orgId, {
      state: "ready",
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
