/**
 * Repair tenant first admins and tenant project grants (RFC-FIRST-ADMIN-INVITATION-AND-TENANT-ROLE-GRANTS,
 * §5 D12, §6.6, §10 P4).
 *
 * Run: pnpm platform:repair-first-admins            # dry-run (default; prints the plan, writes nothing)
 *      pnpm platform:repair-first-admins --apply   # executes the plan
 *      pnpm platform:repair-first-admins --grants-only | --initial-only
 *
 * This is a standalone operator CLI over the same building blocks the API uses: the ZITADEL provisioner
 * (grant union/readback, ACTIVE first admin + ORG_OWNER + project roles), the provisioning store/service
 * (same invite path and step merge), the auth-owned set-password link issuer + branded Noname mail
 * (enqueue through the existing notifications storage/queue path), and the evidence audit stream.
 * It does not add a route; the existing platform invite row remains the way to retry a single tenant.
 */
import "dotenv/config";
import { FIRST_ADMIN_ROLE_KEYS } from "@noname/auth";
import { createBootAuthMail } from "../packages/server/src/composition/auth-mail";
import { CREDENTIAL_ACTIONS } from "../packages/server/src/domains/auth/platform-access";
import { SET_PASSWORD_INVITE_REDIRECT } from "../packages/server/src/domains/auth/set-password-policy";
import { createEvidencePostgresService } from "../packages/server/src/domains/evidence/adapters/postgres";
import { createNotificationsStorage } from "../packages/server/src/domains/notifications/adapters/postgres";
import { getCommsQueue } from "../packages/server/src/domains/notifications/delivery/queue";
import { queueRenderedEmail } from "../packages/server/src/domains/notifications/outbound";
import { createTenantDirectoryPostgresStore } from "../packages/server/src/domains/tenant-registry/adapters/postgres";
import { createTenantProvisioningStore } from "../packages/server/src/domains/tenant-registry/provisioning/adapters/postgres";
import {
  createZitadelProvisioner,
  deleteTenantUser,
  listInitialTenantUsers,
  listOrgOwnerUserIds,
  readProjectOwnerOrgId,
  readTenantGrantRoleKeys,
} from "../packages/server/src/domains/tenant-registry/provisioning/adapters/zitadel";
import {
  isStaleInitialInviteError,
  parseRepairArgs,
  REPAIR_USAGE,
  type RepairDeps,
  runRepairFirstAdmins,
  tenantOrgsForRepair,
} from "../packages/server/src/domains/tenant-registry/provisioning/repair";
import {
  createTenantProvisioningService,
  TENANT_PROJECT_ROLE_KEYS,
} from "../packages/server/src/domains/tenant-registry/provisioning/service";
import { createDatabase } from "../packages/server/src/drizzle";
import { createPlatformCredentials } from "../packages/server/src/routes/platform-audit";

const ACTOR_ID = "repair-first-admins";
/** Upper bound for the directory read; hitting it fails loudly instead of silently skipping tenants. */
const TENANT_DIRECTORY_LIMIT = 100_000;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required to run the repair CLI`);
  return value;
}

function buildDeps(): RepairDeps {
  const databaseUrl = requiredEnv("DATABASE_URL");
  const platformOrgId = requiredEnv("PLATFORM_ORG_ID");
  const db = createDatabase(databaseUrl, 2);

  const evidence = createEvidencePostgresService(db);
  const platformCredentials = createPlatformCredentials(evidence);
  const provisioningStore = createTenantProvisioningStore(db);
  const provisioner = createZitadelProvisioner();
  const directory = createTenantDirectoryPostgresStore(db, { listTenantSlugs: async () => [] });

  const recordCredential = async (input: {
    orgId: string;
    accountId: string;
    accountName: string;
    roleKey: string;
    action?: "created" | "revoked";
  }): Promise<void> => {
    const actions =
      input.action === "revoked"
        ? [CREDENTIAL_ACTIONS.REVOKED]
        : [CREDENTIAL_ACTIONS.CREATED, CREDENTIAL_ACTIONS.GRANTED];
    for (const action of actions) {
      await platformCredentials.record({
        action,
        orgId: input.orgId,
        accountId: input.accountId,
        accountName: input.accountName,
        role: input.roleKey,
        actorType: "service",
        actorId: ACTOR_ID,
      });
    }
  };

  const provisioning = createTenantProvisioningService(
    provisioningStore,
    {
      // `invite` never touches the directory (the record already exists); these are unused by the
      // repair path and fail loudly if a future caller reaches them from here.
      upsert: async () => {
        throw new Error("repair CLI must not write the tenant directory");
      },
      list: async () => [],
      setStatus: async () => {
        throw new Error("repair CLI must not change tenant directory status");
      },
    },
    provisioner,
    undefined,
    recordCredential,
  );

  // The mail composition is built lazily: a dry-run that finds nothing to convert never needs the origin
  // template or a notification store, so read-only use cannot fail on mail configuration.
  let linksCache: ReturnType<typeof createBootAuthMail> | null = null;
  const links = () => {
    if (linksCache) return linksCache;
    const notificationsStorage = createNotificationsStorage(db);
    // Mail rides the same enqueue path the API uses (delivery row + BullMQ comms lane); the worker resolves
    // the tenant's real provider credentials at send time. This CLI does not need them to enqueue.
    const enqueueEmail: NonNullable<Parameters<typeof createBootAuthMail>[0]>["enqueueEmail"] = (
      senderOrgId,
      input,
    ) =>
      queueRenderedEmail(
        {
          secrets: { resolveCommsCredentials: async () => null },
          storage: notificationsStorage,
          queue: (lane) => getCommsQueue(lane),
        },
        senderOrgId,
        input,
      );
    linksCache = createBootAuthMail({ enqueueEmail }, platformOrgId);
    return linksCache;
  };

  return {
    async listTenants() {
      const entries = await directory.list({ limit: TENANT_DIRECTORY_LIMIT });
      if (entries.length >= TENANT_DIRECTORY_LIMIT) {
        throw new Error(
          `tenant directory returned ${entries.length} rows (limit ${TENANT_DIRECTORY_LIMIT}); refusing a silently truncated repair — paginate the directory list before re-running`,
        );
      }
      return tenantOrgsForRepair(entries, platformOrgId);
    },
    listInitialUsers: listInitialTenantUsers,
    listOrgOwnerUserIds,
    readProjectOwnerOrgId,
    readGrantRoleKeys: readTenantGrantRoleKeys,
    ensureGrant: (orgId) => provisioner.ensureProjectGrant(orgId, TENANT_PROJECT_ROLE_KEYS),
    async getProvisioning(orgId) {
      const record = await provisioningStore.get(orgId);
      if (!record) return null;
      return { steps: record.steps, lastError: record.lastError };
    },
    deleteInitialUser: deleteTenantUser,
    async invite(orgId, email) {
      const record = await provisioning.invite(orgId, email);
      const detail = record.steps.invite?.detail as { userId?: unknown } | undefined;
      const userId = typeof detail?.userId === "string" ? detail.userId : undefined;
      if (!userId) throw new Error("invite completed without steps.invite.detail.userId");
      return { userId };
    },
    async convertWithoutRecord(orgId, email) {
      // A legacy tenant org with no provisioning record still gets the same first-admin invariants:
      // catalog grant, ACTIVE human, ORG_OWNER, first-admin project roles and credential audit. Only the
      // provisioning step (which does not exist) cannot be updated.
      await provisioner.ensureProjectGrant(orgId, TENANT_PROJECT_ROLE_KEYS);
      const { userId } = await provisioner.ensureFirstAdmin({ orgId, email });
      for (const roleKey of ["ORG_OWNER", ...FIRST_ADMIN_ROLE_KEYS]) {
        await recordCredential({ orgId, accountId: userId, accountName: email, roleKey });
      }
      return { userId };
    },
    async clearStaleInviteError(orgId) {
      const record = await provisioningStore.get(orgId);
      // Only the stale INITIAL invite failure is cleared; an unrelated failed run's lastError stays truthful.
      if (isStaleInitialInviteError(record?.lastError)) {
        await provisioningStore.update(orgId, { lastError: null });
      }
    },
    async issueInviteLink({ orgId, userId, slug }) {
      return links().issuer.issue({
        orgId,
        userId,
        slug,
        redirect: SET_PASSWORD_INVITE_REDIRECT,
      });
    },
    sendSetPasswordMail({ orgId, userId, email, slug, url }) {
      return links().mail.send({
        flow: "first_admin_invite",
        orgId,
        to: email,
        slug,
        url,
        userId,
      });
    },
    async recordRepairAudit(input) {
      const occurredAt = new Date();
      const conversions = input.conversions.map((conversion) => ({ ...conversion }));
      // Platform stream: one row per repaired/failed org, after all work and the final result are known.
      await evidence.audit({
        orgId: platformOrgId,
        action: input.ok ? "platform.first_admin.repaired" : "platform.first_admin.repair_failed",
        actorType: "service",
        actorId: ACTOR_ID,
        subjectType: "platform.tenant_directory",
        subjectId: input.orgId,
        metadata: {
          orgId: input.orgId,
          slug: input.slug,
          ok: input.ok,
          grantChanged: input.grantChanged,
          grantAdded: [...input.grantAdded],
          ...(input.grantError ? { grantError: input.grantError } : {}),
          converted: conversions.length,
          conversions,
          errors: [...input.errors],
        },
        occurredAt,
      });
      // Tenant stream: the repaired account's own audit row, one per converted user.
      for (const conversion of conversions) {
        await evidence.audit({
          orgId: input.orgId,
          action: "auth.first_admin.repaired",
          actorType: "service",
          actorId: ACTOR_ID,
          subjectType: "user",
          subjectId: conversion.newUserId,
          metadata: {
            email: conversion.email,
            oldUserId: conversion.oldUserId,
            newUserId: conversion.newUserId,
            grantChanged: input.grantChanged,
            stepUpdated: conversion.stepUpdated,
            ...(conversion.mailQueued !== undefined ? { mailQueued: conversion.mailQueued } : {}),
            warnings: [...conversion.warnings],
          },
          occurredAt,
        });
      }
    },
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.log(line),
  };
}

const parsed = parseRepairArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.error(`repair-first-admins: ${parsed.error}\n\n${REPAIR_USAGE}`);
  process.exit(2);
}
if (parsed.args.help) {
  console.log(REPAIR_USAGE);
  process.exit(0);
}

try {
  const summary = await runRepairFirstAdmins(parsed.args, buildDeps());
  process.exit(summary.failures === 0 ? 0 : 1);
} catch (cause) {
  console.error(`repair-first-admins: ${cause instanceof Error ? cause.message : String(cause)}`);
  process.exit(1);
}
