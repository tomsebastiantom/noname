import { ContractError } from "../../../kernel/errors/domain-error";
import { TENANT_PROJECT_ROLE_KEYS } from "./service";

/**
 * First-admin repair policy (RFC §5 D12, §6.6, §10 P4): expand every tenant's project grant to the
 * catalog and convert legacy `USER_STATE_INITIAL` first admins to the Option A flow.
 *
 * The policy is a pure orchestration over narrow ports so the coordinator (and a test) can drive it
 * without live ZITADEL/Postgres: dry-run reads only (`list*`, `read*`, `get*`); `--apply` is the only
 * path that may delete, invite, issue a link, mail, clear a stale error or record audit.
 *
 * Failure contract: the steps after the delete are not one atomic IdP/DB transaction (ZITADEL has no
 * such transaction). `provisioning.invite` completes the ACTIVE human + roles + invite step before any
 * link/mail is requested, so a link/mail failure leaves a usable ACTIVE account whose invitee can reset
 * through the normal admin reset / Forgot password paths. A failure after the delete and before the
 * ACTIVE replacement exists is reported per org (nonzero exit, `platform.first_admin.repair_failed`)
 * and recovered by the operator re-inviting — never by silently recreating a possibly-ACTIVE replacement.
 *
 * Audit is one platform row per repaired/failed org, written after all work for that org and after its
 * result is known; a failure of the audit sink is reported as its own failure and never flips a
 * completed conversion to "failed" or aborts the remaining tenants.
 */

export const REPAIR_USAGE = `Usage: pnpm platform:repair-first-admins [options]

Repairs tenant first admins and tenant project grants (B1):
  - expands every tenant project grant to the full tenant role catalog;
  - converts legacy ZITADEL INITIAL ORG_OWNER first admins to ACTIVE at invite, grants their roles,
    sends a fresh Noname set-password link, and records audit.
Dry-run is the default and writes nothing. Re-running --apply is a no-op once repaired.

Options:
  --apply          execute the planned work (default: dry-run, print only)
  --grants-only    only expand tenant project grants
  --initial-only   only convert legacy INITIAL first admins
  --help, -h       show this help
`;

export type RepairArgs = {
  apply: boolean;
  grantsOnly: boolean;
  initialOnly: boolean;
  help: boolean;
};

export type RepairArgParse = { ok: true; args: RepairArgs } | { ok: false; error: string };

/** Pure argument parser (CLI tests and the script share one rule). */
export function parseRepairArgs(argv: readonly string[]): RepairArgParse {
  let apply = false;
  let grantsOnly = false;
  let initialOnly = false;
  let help = false;
  for (const arg of argv) {
    switch (arg) {
      case "--apply":
        apply = true;
        break;
      case "--grants-only":
        grantsOnly = true;
        break;
      case "--initial-only":
        initialOnly = true;
        break;
      case "--help":
      case "-h":
        help = true;
        break;
      default:
        return { ok: false, error: `Unknown option "${arg}"` };
    }
  }
  if (help) {
    return { ok: true, args: { apply: false, grantsOnly: false, initialOnly: false, help: true } };
  }
  if (grantsOnly && initialOnly) {
    return {
      ok: false,
      error:
        "--grants-only and --initial-only cannot be combined; run once for each scope or omit both",
    };
  }
  return { ok: true, args: { apply, grantsOnly, initialOnly, help: false } };
}

export type RepairTenant = { orgId: string; slug: string };

/**
 * The tenant orgs the repair may touch: every directory row except the platform org (RFC §6.6
 * "every tenant org (not the platform org)"). Kept pure so the platform exclusion is unit-tested.
 */
export function tenantOrgsForRepair(
  entries: ReadonlyArray<{ orgId: string; slug: string; isPlatform?: boolean }>,
  platformOrgId: string,
): RepairTenant[] {
  return entries
    .filter((entry) => entry.orgId !== platformOrgId && entry.isPlatform !== true)
    .map((entry) => ({ orgId: entry.orgId, slug: entry.slug }));
}

/**
 * Whether a stored `lastError` is the legacy INITIAL first-admin invite failure (the only error the
 * repair may clear after converting the user). Matched by the typed state marker / repair command, not
 * by the English word "initial" — `"no site locale initializer configured…"` is unrelated and must
 * stay truthful.
 */
export function isStaleInitialInviteError(message: string | null | undefined): boolean {
  if (!message) return false;
  return /USER_STATE_INITIAL/.test(message) || /platform:repair-first-admins/.test(message);
}

export type RepairInitialCandidate = { userId: string; email: string };

export type RepairProvisioningRecord = {
  steps: {
    /** Step detail is external JSON; the policy narrows the fields it reads. */
    invite?: { status?: string; detail?: unknown };
  };
  lastError: string | null;
};

export type RepairConversionAudit = {
  email: string;
  oldUserId: string;
  newUserId: string;
  mailQueued?: boolean;
  warnings: string[];
  /** False when the tenant org had no provisioning record, so `steps.invite.detail` could not be updated. */
  stepUpdated: boolean;
};

export type RepairAuditInput = {
  orgId: string;
  slug: string;
  ok: boolean;
  grantChanged: boolean;
  grantAdded: readonly string[];
  grantError?: string;
  conversions: readonly RepairConversionAudit[];
  errors: readonly string[];
};

export type RepairDeps = {
  listTenants(): Promise<RepairTenant[]>;
  /**
   * Org that owns the configured tenant project, if it can be read. A tenant that owns the project has
   * no project grant (granting it to itself is invalid), so its grant scope is complete/not applicable.
   */
  readProjectOwnerOrgId?: () => Promise<string | null>;
  /** Org-scoped INITIAL humans in this tenant org. */
  listInitialUsers(orgId: string): Promise<RepairInitialCandidate[]>;
  /** User ids holding the ZITADEL org role `ORG_OWNER` in this tenant org. */
  listOrgOwnerUserIds(orgId: string): Promise<string[]>;
  readGrantRoleKeys(orgId: string): Promise<string[]>;
  ensureGrant(orgId: string): Promise<void>;
  getProvisioning(orgId: string): Promise<RepairProvisioningRecord | null>;
  /**
   * Delete a user only after re-reading its org-scoped state; the adapter refuses any target that is
   * no longer `USER_STATE_INITIAL` (the destructive invariant is enforced at the port, not by caller trust).
   */
  deleteInitialUser(orgId: string, userId: string): Promise<void>;
  /** The normal invite path (`provisioning.invite`), returning the new user id from the step detail. */
  invite(orgId: string, email: string): Promise<{ userId: string }>;
  /** Conversion for a legacy tenant org with no provisioning record (no step to update). */
  convertWithoutRecord(orgId: string, email: string): Promise<{ userId: string }>;
  /** Clears `lastError` only when `isStaleInitialInviteError` holds. */
  clearStaleInviteError(orgId: string): Promise<void>;
  issueInviteLink(input: { orgId: string; userId: string; slug: string }): Promise<{ url: string }>;
  sendSetPasswordMail(input: {
    orgId: string;
    userId: string;
    email: string;
    slug: string;
    url: string;
  }): Promise<{ queued: boolean }>;
  recordRepairAudit(input: RepairAuditInput): Promise<void>;
  delay(ms: number): Promise<void>;
  log(line: string): void;
};

export type RepairGrantStatus = "complete" | "would-update" | "updated" | "failed" | "skipped";

export type RepairInitialStatus = "would-convert" | "converted" | "failed";

export type RepairInitialResult = {
  userId: string;
  email: string;
  reason: "ORG_OWNER" | "STEP_REFERENCE";
  status: RepairInitialStatus;
  newUserId?: string;
  mailQueued?: boolean;
  /** False when there was no provisioning record (so the invite step could not be updated). */
  stepUpdated?: boolean;
  warnings: string[];
  error?: string;
};

export type RepairOrgResult = {
  orgId: string;
  slug: string;
  ok: boolean;
  grant: { status: RepairGrantStatus; missing: string[]; added?: string[]; error?: string };
  initial: RepairInitialResult[];
  errors: string[];
  auditError?: string;
};

export type RepairSummary = {
  dryRun: boolean;
  scope: { grants: boolean; initial: boolean };
  tenants: number;
  grantsWouldChange: number;
  grantsChanged: number;
  initialWouldConvert: number;
  converted: number;
  failures: number;
  results: RepairOrgResult[];
};

  const CATALOG: readonly string[] = TENANT_PROJECT_ROLE_KEYS;

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * The INITIAL-state refusal from `ensureActiveHumanAdmin` after a delete can be a lagging user search.
 * Its typed code is carried as data, so the retry does not read prose.
 */
function isStaleInitialRefusal(cause: unknown): boolean {
  const code = (cause as { code?: unknown } | null)?.code;
  return code === "FIRST_ADMIN_INITIAL_USER";
}

/** After the delete, the org-scoped user search can lag; wait boundedly before the invite. */
async function waitForInitialUserGone(
  deps: Pick<RepairDeps, "listInitialUsers" | "delay">,
  orgId: string,
  userId: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (attempt > 0) await deps.delay(250);
    const remaining = await deps.listInitialUsers(orgId);
    if (!remaining.some((user) => user.userId === userId)) return true;
  }
  return false;
}

/**
 * Call the normal invite path, retrying only a typed stale-INITIAL refusal (the deleted row visible to
 * ZITADEL's search index for a moment). Any other failure propagates immediately.
 */
async function inviteReplacement(
  deps: Pick<RepairDeps, "invite" | "delay">,
  orgId: string,
  email: string,
): Promise<{ userId: string }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      return await deps.invite(orgId, email);
    } catch (cause) {
      lastError = cause;
      if (!isStaleInitialRefusal(cause)) throw cause;
      await deps.delay(300);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * Run the repair plan through the injected ports. Dry-run (the default) performs only reads.
 */
export async function runRepairFirstAdmins(
  args: Pick<RepairArgs, "apply" | "grantsOnly" | "initialOnly">,
  deps: RepairDeps,
): Promise<RepairSummary> {
  const apply = args.apply;
  const doGrants = !args.initialOnly;
  const doInitial = !args.grantsOnly;
  const scopeLabel = doGrants && doInitial ? "grants+initial" : doGrants ? "grants" : "initial";

  deps.log(
    `repair-first-admins: ${apply ? "APPLY" : "DRY RUN (no changes)"} — scope=${scopeLabel}`,
  );

  let projectOwnerOrgId: string | null = null;
  if (deps.readProjectOwnerOrgId) {
    try {
      projectOwnerOrgId = await deps.readProjectOwnerOrgId();
    } catch (cause) {
      deps.log(
        `repair-first-admins: note could not read the tenant project owner: ${errorMessage(cause)}`,
      );
    }
  }

  const tenants = await deps.listTenants();
  const results: RepairOrgResult[] = [];
  let grantsWouldChange = 0;
  let grantsChanged = 0;
  let initialWouldConvert = 0;
  let converted = 0;
  let failures = 0;

  for (const tenant of tenants) {
    const { orgId, slug } = tenant;
    // A tenant that owns the configured project has no project grant (granting a project to its own
    // org is invalid in ZITADEL); its grant scope is complete/not applicable.
    const ownsProject = projectOwnerOrgId !== null && projectOwnerOrgId === orgId;
    const result: RepairOrgResult = {
      orgId,
      slug,
      ok: true,
      grant: doGrants ? { status: "complete", missing: [] } : { status: "skipped", missing: [] },
      initial: [],
      errors: [],
    };
    let grantChanged = false;
    let grantAdded: string[] = [];
    let grantError: string | undefined;
    // Baseline for a grant that `--initial-only` may expand implicitly through the invite path.
    let initialGrantBaseline: string[] | null = null;

    // ---- grants -------------------------------------------------------------
    if (doGrants && ownsProject) {
      deps.log(
        `grant org=${orgId} slug=${slug}: complete (tenant owns the project; no project grant applies)`,
      );
    } else if (doGrants) {
      try {
        const before = await deps.readGrantRoleKeys(orgId);
        initialGrantBaseline = before;
        const missing = CATALOG.filter((key) => !before.includes(key));
        if (missing.length === 0) {
          deps.log(`grant org=${orgId} slug=${slug}: complete`);
        } else if (!apply) {
          result.grant = { status: "would-update", missing };
          grantsWouldChange += 1;
          deps.log(`grant org=${orgId} slug=${slug}: would update; missing=${missing.join(",")}`);
        } else {
          await deps.ensureGrant(orgId);
          const after = await deps.readGrantRoleKeys(orgId);
          grantAdded = after.filter((key) => !before.includes(key));
          const stillMissing = CATALOG.filter((key) => !after.includes(key));
          if (stillMissing.length > 0) {
            throw new ContractError("project grant readback", [
              `still missing: ${stillMissing.join(",")}`,
            ]);
          }
          grantChanged = grantAdded.length > 0;
          result.grant = { status: "updated", missing: [], added: grantAdded };
          if (grantChanged) grantsChanged += 1;
          deps.log(
            `grant org=${orgId} slug=${slug}: updated; added=${grantAdded.join(",") || "(none)"}`,
          );
        }
      } catch (cause) {
        grantError = errorMessage(cause);
        result.grant = { status: "failed", missing: [], error: grantError };
        result.ok = false;
        result.errors.push(`grant: ${grantError}`);
        failures += 1;
        deps.log(`grant org=${orgId} slug=${slug}: FAILED ${grantError}`);
      }
    }

    // ---- legacy INITIAL first admins ---------------------------------------
    if (doInitial) {
      let candidates: Array<{
        userId: string;
        email: string;
        reason: "ORG_OWNER" | "STEP_REFERENCE";
      }> = [];
      try {
        const [initialUsers, ownerIds, record] = await Promise.all([
          deps.listInitialUsers(orgId),
          deps.listOrgOwnerUserIds(orgId),
          deps.getProvisioning(orgId),
        ]);
        const owners = new Set(ownerIds);
        const inviteDetail = record?.steps.invite?.detail as { userId?: unknown } | undefined;
        const referencedUserId =
          typeof inviteDetail?.userId === "string" ? inviteDetail.userId.trim() : undefined;
        candidates = initialUsers
          .map((user) => {
            const isOwner = owners.has(user.userId);
            const isReferenced = !!referencedUserId && referencedUserId === user.userId;
            if (!isOwner && !isReferenced) return null;
            return {
              userId: user.userId,
              email: user.email,
              reason: (isOwner ? "ORG_OWNER" : "STEP_REFERENCE") as "ORG_OWNER" | "STEP_REFERENCE",
            };
          })
          .filter(
            (
              candidate,
            ): candidate is {
              userId: string;
              email: string;
              reason: "ORG_OWNER" | "STEP_REFERENCE";
            } => candidate !== null,
          );

        // `--initial-only` can still expand a narrow grant because the invite path ensures the catalog
        // first (D6). Report that honestly in both dry-run and apply rather than claiming no change.
        if (!doGrants && !ownsProject && candidates.length > 0) {
          try {
            const baseline = await deps.readGrantRoleKeys(orgId);
            initialGrantBaseline = baseline;
            const missing = CATALOG.filter((key) => !baseline.includes(key));
            if (missing.length > 0) {
              if (!apply) {
                result.grant = { status: "would-update", missing };
                grantsWouldChange += 1;
                deps.log(
                  `grant org=${orgId} slug=${slug}: would update via invite; missing=${missing.join(",")}`,
                );
              } else {
                deps.log(
                  `grant org=${orgId} slug=${slug}: checked before invite; missing=${missing.join(",")}`,
                );
              }
            }
          } catch (cause) {
            const baselineError = errorMessage(cause);
            deps.log(
              `grant org=${orgId} slug=${slug}: note could not read grant before invite conversion: ${baselineError}`,
            );
          }
        }

        for (const candidate of candidates) {
          initialWouldConvert += 1;
          if (!apply) {
            const recordPresent = await deps
              .getProvisioning(orgId)
              .then((current) => current !== null)
              .catch(() => false);
            result.initial.push({
              userId: candidate.userId,
              email: candidate.email,
              reason: candidate.reason,
              status: "would-convert",
              warnings: [],
              ...(recordPresent ? {} : { stepUpdated: false }),
            });
            deps.log(
              `initial org=${orgId} slug=${slug}: would convert user=${candidate.userId} email=${candidate.email} reason=${candidate.reason}${recordPresent ? "" : " (no provisioning record; invite step would not be updated)"}`,
            );
            continue;
          }

          // apply ------------------------------------------------------------
          const oldUserId = candidate.userId;
          try {
            await deps.deleteInitialUser(orgId, oldUserId);
            const gone = await waitForInitialUserGone(deps, orgId, oldUserId);
            if (!gone) {
              deps.log(
                `initial org=${orgId} slug=${slug}: note user=${oldUserId} still visible in org-scoped search after delete; inviting with bounded retry`,
              );
            }
            const record = await deps.getProvisioning(orgId);
            const stepUpdated = record !== null;
            const replacement = record
              ? await inviteReplacement(deps, orgId, candidate.email)
              : await deps.convertWithoutRecord(orgId, candidate.email);
            const newUserId = replacement.userId;
            if (!newUserId) {
              throw new ContractError("invite result", ["provisioning.invite returned no user id"]);
            }
            // The invite step already merged done/detail; clear only a stale INITIAL invite error.
            if (record) await deps.clearStaleInviteError(orgId);

            const warnings: string[] = [];
            let mailQueued: boolean | undefined;
            try {
              const { url } = await deps.issueInviteLink({ orgId, userId: newUserId, slug });
              const sent = await deps.sendSetPasswordMail({
                orgId,
                userId: newUserId,
                email: candidate.email,
                slug,
                url,
              });
              mailQueued = sent.queued;
            } catch (cause) {
              warnings.push(`set-password link/mail failed: ${errorMessage(cause)}`);
            }
            if (mailQueued === false) {
              warnings.push(
                "set-password email was not queued; the account is ACTIVE — re-invite or use Forgot password",
              );
            }
            if (warnings.length > 0) {
              // The conversion itself succeeded; warnings make the org/audit non-ok and the exit nonzero.
              failures += 1;
              result.ok = false;
              result.errors.push(`initial ${candidate.email}: ${warnings.join("; ")}`);
            }

            converted += 1;
            result.initial.push({
              userId: oldUserId,
              email: candidate.email,
              reason: candidate.reason,
              status: "converted",
              newUserId,
              ...(mailQueued !== undefined ? { mailQueued } : {}),
              stepUpdated,
              warnings,
            });
            const mailWord =
              mailQueued === undefined ? "failed" : mailQueued ? "queued" : "not-queued";
            const stepNote = stepUpdated
              ? ""
              : " (no provisioning record; invite step not updated)";
            deps.log(
              `initial org=${orgId} slug=${slug}: converted old=${oldUserId} new=${newUserId} email=${candidate.email} mail=${mailWord}${warnings.length > 0 ? " with warnings" : ""}${stepNote}`,
            );
          } catch (cause) {
            const error = errorMessage(cause);
            result.initial.push({
              userId: candidate.userId,
              email: candidate.email,
              reason: candidate.reason,
              status: "failed",
              warnings: [],
              error,
            });
            result.ok = false;
            result.errors.push(`initial ${candidate.email}: ${error}`);
            failures += 1;
            deps.log(
              `initial org=${orgId} slug=${slug}: FAILED user=${candidate.userId} email=${candidate.email}: ${error}`,
            );
          }
        }
      } catch (cause) {
        const error = errorMessage(cause);
        result.ok = false;
        result.errors.push(`initial plan: ${error}`);
        failures += 1;
        deps.log(`initial org=${orgId} slug=${slug}: FAILED plan: ${error}`);
      }
    }

    // ---- final grant truth-up for implicit / recovery paths ----------------
    const anyConverted = result.initial.some((entry) => entry.status === "converted");
    if (apply && !ownsProject && (grantError || (!doGrants && anyConverted))) {
      try {
        const finalKeys = await deps.readGrantRoleKeys(orgId);
        const missing = CATALOG.filter((key) => !finalKeys.includes(key));
        if (missing.length === 0) {
          const baseline = initialGrantBaseline;
          const added = baseline ? finalKeys.filter((key) => !baseline.includes(key)) : grantAdded;
          if (added.length > 0) {
            grantAdded = added;
            grantChanged = true;
            grantsChanged += 1;
            result.grant = { status: "updated", missing: [], added };
            deps.log(
              `grant org=${orgId} slug=${slug}: ${grantError ? "resolved by invite" : "updated via invite"}; added=${added.join(",")}`,
            );
          } else if (grantError && result.grant.status === "failed") {
            // Invite's ensureGrant recovered the grant; keep `result.ok` false for the earlier grant scope
            // failure? No: the end state is repaired, but the failed step is still a recorded failure — the
            // audit row's ok is false only if the org still has failures. Treat the final state as repaired.
            deps.log(
              `grant org=${orgId} slug=${slug}: full catalog present after invite; earlier grant step failure is superseded`,
            );
          }
        } else if (
          result.grant.status === "skipped" ||
          result.grant.status === "would-update" ||
          result.grant.status === "complete"
        ) {
          // --initial-only (or an earlier non-grant failure) did not repair the grant.
          result.grant = {
            status: "failed",
            missing,
            error: `grant still missing: ${missing.join(",")}`,
          };
          result.ok = false;
          result.errors.push(`grant: grant still missing: ${missing.join(",")}`);
          failures += 1;
          deps.log(
            `grant org=${orgId} slug=${slug}: FAILED grant still missing: ${missing.join(",")}`,
          );
        }
      } catch (cause) {
        const error = errorMessage(cause);
        result.ok = false;
        result.errors.push(`grant verify: ${error}`);
        failures += 1;
        deps.log(`grant org=${orgId} slug=${slug}: FAILED verify: ${error}`);
      }
    }

    // ---- one truthful audit row per org (apply only) -----------------------
    const conversions: RepairConversionAudit[] = result.initial
      .filter((entry) => entry.status === "converted" && entry.newUserId)
      .map((entry) => ({
        email: entry.email,
        oldUserId: entry.userId,
        newUserId: entry.newUserId as string,
        ...(entry.mailQueued !== undefined ? { mailQueued: entry.mailQueued } : {}),
        warnings: entry.warnings,
        stepUpdated: entry.stepUpdated !== false,
      }));
    const attemptedOrChanged =
      grantChanged ||
      result.grant.status === "failed" ||
      result.initial.length > 0 ||
      result.errors.length > 0;
    if (apply && attemptedOrChanged) {
      try {
        await deps.recordRepairAudit({
          orgId,
          slug,
          ok: result.ok,
          grantChanged,
          grantAdded,
          ...(grantError ? { grantError } : {}),
          conversions,
          errors: result.errors,
        });
        deps.log(
          `audit org=${orgId} slug=${slug}: ok=${result.ok} conversions=${conversions.length}`,
        );
      } catch (cause) {
        const error = errorMessage(cause);
        result.ok = false;
        result.auditError = error;
        result.errors.push(`audit: ${error}`);
        failures += 1;
        deps.log(`audit org=${orgId} slug=${slug}: FAILED ${error}`);
      }
    }

    results.push(result);
  }

  deps.log(
    `summary: tenants=${tenants.length} grantsWouldChange=${grantsWouldChange} grantsChanged=${grantsChanged} initialWouldConvert=${initialWouldConvert} converted=${converted} failures=${failures}`,
  );

  return {
    dryRun: !apply,
    scope: { grants: doGrants, initial: doInitial },
    tenants: tenants.length,
    grantsWouldChange,
    grantsChanged,
    initialWouldConvert,
    converted,
    failures,
    results,
  };
}
