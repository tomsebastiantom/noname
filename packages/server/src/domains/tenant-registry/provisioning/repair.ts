import { TENANT_PROJECT_ROLE_KEYS } from "./service";

/**
 * First-admin repair policy (RFC §5 D12, §6.6, §10 P4): expand every tenant's project grant to the
 * catalog and convert legacy `USER_STATE_INITIAL` first admins to the Option A flow.
 *
 * The policy is a pure orchestration over narrow ports so the coordinator (and a test) can drive it
 * without live ZITADEL/Postgres: dry-run reads only (`list*`, `read*`, `get*`); `--apply` is the only
 * path that may delete, invite, issue a link, mail, clear a stale error or record audit.
 *
 * Failure contract: the four steps after the delete are not one atomic IdP/DB transaction (ZITADEL has
 * no such transaction). The ACTIVE human + roles + invite step are completed by `provisioning.invite`
 * before any link/mail is requested, so a link/mail failure leaves a usable ACTIVE account whose
 * invitee can reset through the normal admin reset / Forgot password paths; a failure after the delete
 * and before the ACTIVE replacement exists is reported per org (nonzero exit) and recovered by the
 * operator re-inviting (`POST /api/platform/tenants/:orgId/invite`) — never by silently recreating a
 * possibly ACTIVE replacement.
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
  if (help)
    return { ok: true, args: { apply: false, grantsOnly: false, initialOnly: false, help: true } };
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

export type RepairInitialCandidate = { userId: string; email: string };

export type RepairProvisioningRecord = {
  steps: {
    /** Step detail is external JSON; the policy narrows the fields it reads. */
    invite?: { status?: string; detail?: unknown };
  };
  lastError: string | null;
};

export type RepairAuditInput = {
  orgId: string;
  slug: string;
  ok: boolean;
  grantChanged: boolean;
  grantAdded: readonly string[];
  converted: boolean;
  email?: string;
  oldUserId?: string;
  newUserId?: string;
  mailQueued?: boolean;
  error?: string;
};

export type RepairDeps = {
  listTenants(): Promise<RepairTenant[]>;
  /** Org-scoped INITIAL humans in this tenant org. */
  listInitialUsers(orgId: string): Promise<RepairInitialCandidate[]>;
  /** User ids holding the ZITADEL org role `ORG_OWNER` in this tenant org. */
  listOrgOwnerUserIds(orgId: string): Promise<string[]>;
  readGrantRoleKeys(orgId: string): Promise<string[]>;
  ensureGrant(orgId: string): Promise<void>;
  getProvisioning(orgId: string): Promise<RepairProvisioningRecord | null>;
  deleteInitialUser(orgId: string, userId: string): Promise<void>;
  /** The normal invite path (`provisioning.invite`), returning the new user id from the step detail. */
  invite(orgId: string, email: string): Promise<{ userId: string }>;
  /** Conversion for a legacy tenant org with no provisioning record (no step to update). */
  convertWithoutRecord(orgId: string, email: string): Promise<{ userId: string }>;
  /** Clears `lastError` only when it is the stale INITIAL invite failure. */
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
  warnings: string[];
  error?: string;
};

export type RepairOrgResult = {
  orgId: string;
  slug: string;
  ok: boolean;
  grant: { status: RepairGrantStatus; missing: string[]; added?: string[]; error?: string };
  initial: RepairInitialResult[];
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

  const tenants = await deps.listTenants();
  const results: RepairOrgResult[] = [];
  let grantsWouldChange = 0;
  let grantsChanged = 0;
  let initialWouldConvert = 0;
  let converted = 0;
  let failures = 0;

  for (const tenant of tenants) {
    const { orgId, slug } = tenant;
    const result: RepairOrgResult = {
      orgId,
      slug,
      ok: true,
      grant: doGrants ? { status: "complete", missing: [] } : { status: "skipped", missing: [] },
      initial: [],
    };

    // ---- grants -------------------------------------------------------------
    let grantAdded: string[] = [];
    let grantChanged = false;
    if (doGrants) {
      try {
        const before = await deps.readGrantRoleKeys(orgId);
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
            throw new Error(`grant readback is still missing: ${stillMissing.join(",")}`);
          }
          grantChanged = grantAdded.length > 0;
          result.grant = { status: "updated", missing: [], added: grantAdded };
          if (grantChanged) grantsChanged += 1;
          deps.log(
            `grant org=${orgId} slug=${slug}: updated; added=${grantAdded.join(",") || "(none)"}`,
          );
        }
      } catch (cause) {
        const error = errorMessage(cause);
        result.grant = { status: "failed", missing: [], error };
        result.ok = false;
        failures += 1;
        deps.log(`grant org=${orgId} slug=${slug}: FAILED ${error}`);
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
        if (candidates.length === 0) {
          result.initial = [];
        }
        for (const candidate of candidates) {
          initialWouldConvert += 1;
          if (!apply) {
            result.initial.push({
              userId: candidate.userId,
              email: candidate.email,
              reason: candidate.reason,
              status: "would-convert",
              warnings: [],
            });
            deps.log(
              `initial org=${orgId} slug=${slug}: would convert user=${candidate.userId} email=${candidate.email} reason=${candidate.reason}`,
            );
            continue;
          }

          // apply ------------------------------------------------------------
          const oldUserId = candidate.userId;
          try {
            await deps.deleteInitialUser(orgId, candidate.userId);
            const gone = await waitForInitialUserGone(deps, orgId, candidate.userId);
            if (!gone) {
              deps.log(
                `initial org=${orgId} slug=${slug}: note user=${candidate.userId} still visible in org-scoped search after delete; inviting with bounded retry`,
              );
            }
            const record = await deps.getProvisioning(orgId);
            const replacement = record
              ? await inviteReplacement(deps, orgId, candidate.email)
              : await deps.convertWithoutRecord(orgId, candidate.email);
            const newUserId = replacement.userId;
            if (!newUserId) throw new Error("invite returned no user id");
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
              failures += 1;
              result.ok = false;
            }
            if (mailQueued === false) {
              warnings.push(
                "set-password email was not queued; the account is ACTIVE — re-invite or use Forgot password",
              );
              failures += 1;
              result.ok = false;
            }

            converted += 1;
            result.initial.push({
              userId: oldUserId,
              email: candidate.email,
              reason: candidate.reason,
              status: "converted",
              newUserId,
              ...(mailQueued !== undefined ? { mailQueued } : {}),
              warnings,
            });
            const outcome =
              warnings.length > 0 || mailQueued === false
                ? `converted old=${oldUserId} new=${newUserId} email=${candidate.email} mail=${mailQueued === undefined ? "failed" : mailQueued ? "queued" : "not-queued"} with warnings`
                : `converted old=${oldUserId} new=${newUserId} email=${candidate.email} mail=${mailQueued ? "queued" : "not-queued"}`;
            deps.log(`initial org=${orgId} slug=${slug}: ${outcome}`);
            deps.log(
              `initial org=${orgId} slug=${slug}: audit ok=${warnings.length === 0 && mailQueued !== false} old=${oldUserId} new=${newUserId}`,
            );
            await deps.recordRepairAudit({
              orgId,
              slug,
              ok: warnings.length === 0 && mailQueued !== false,
              grantChanged,
              grantAdded,
              converted: true,
              email: candidate.email,
              oldUserId,
              newUserId,
              ...(mailQueued !== undefined ? { mailQueued } : {}),
              ...(warnings.length > 0 ? { error: warnings.join("; ") } : {}),
            });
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
            failures += 1;
            deps.log(
              `initial org=${orgId} slug=${slug}: FAILED user=${candidate.userId} email=${candidate.email}: ${error}`,
            );
            await deps.recordRepairAudit({
              orgId,
              slug,
              ok: false,
              grantChanged,
              grantAdded,
              converted: false,
              email: candidate.email,
              oldUserId: candidate.userId,
              error,
            });
          }
        }
      } catch (cause) {
        const error = errorMessage(cause);
        result.ok = false;
        failures += 1;
        deps.log(`initial org=${orgId} slug=${slug}: FAILED plan: ${error}`);
      }
    }

    // Grants-only (or failed-plan) audit for a grant-only change/failure.
    if (apply && doGrants && (grantChanged || result.grant.status === "failed")) {
      // A converted candidate already recorded an audit row with grantChanged=true; avoid a second row
      // only when a conversion audit happened in this org.
      const convertedAudit = result.initial.some((entry) => entry.status === "converted");
      if (!convertedAudit) {
        await deps.recordRepairAudit({
          orgId,
          slug,
          ok: result.grant.status !== "failed",
          grantChanged,
          grantAdded,
          converted: false,
          ...(result.grant.error ? { error: result.grant.error } : {}),
        });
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
