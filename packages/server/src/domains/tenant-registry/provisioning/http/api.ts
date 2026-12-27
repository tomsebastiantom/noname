import { PERMISSIONS } from "@noname/auth";
import {
  notificationTemplateRepairRunStartSchema,
  notificationTemplateRepairRunStatusSchema,
  notificationTemplateRepairSummarySchema,
  type PlatformInviteResult,
  platformInviteResultSchema,
  platformTenantCreateRequestSchema,
  platformTenantCreateResultSchema,
} from "@noname/contracts";
import { isReservedStoreSlug, isValidStoreSlug, normalizeStoreSlug } from "@noname/shared";
import { Hono } from "hono";
import { z } from "zod";
import { ok } from "../../../../kernel/http/respond";
import { PLATFORM_HOST_SLUG } from "../../../../platform/site-id";
import { SET_PASSWORD_INVITE_REDIRECT, type SetPasswordLinkIssuer } from "../../../auth";
import { requirePlatformOperator } from "../../../auth/http/middleware";
import type { NotificationTemplateRepairRunStatus } from "../notification-template-repair";
import type { NotificationTemplateRepairSummary } from "../notification-templates";
import {
  invitedUserId,
  type ProvisioningInviteMailer,
  type ProvisioningRecord,
  type ProvisioningService,
} from "../ports";

/**
 * The create body is the contract schema plus the same slug rules the settings write enforces.
 *
 * The old local regex here allowed `a--b`, which the write path then rejected — provisioning could
 * create a tenant that could never save. One shape rule and one reservation check (the constants the
 * tenant admin route and the resolver use), applied before `start` so an invalid locale, email or
 * slug never creates an IdP org or a routing record.
 */
const createSchema = platformTenantCreateRequestSchema
  .superRefine((value, ctx) => {
    // Normalize before every rule: `"Platform"`, `" platform "` and `"  YogaStore  "` must be judged
    // (and stored) as their canonical slug — the settings write, directory row, IdP org and invite
    // link all carry one value.
    const slug = normalizeStoreSlug(value.slug);
    if (!isValidStoreSlug(slug)) {
      ctx.addIssue({
        code: "custom",
        path: ["slug"],
        message: "lowercase, digits and single dashes; 1–63 characters",
      });
      return;
    }
    if (isReservedStoreSlug(slug)) {
      ctx.addIssue({
        code: "custom",
        path: ["slug"],
        message: "reserved for platform infrastructure",
      });
      return;
    }
    if (slug === PLATFORM_HOST_SLUG) {
      ctx.addIssue({
        code: "custom",
        path: ["slug"],
        message: `\`${PLATFORM_HOST_SLUG}\` is reserved for the operator console`,
      });
    }
  })
  .transform((value) => ({ ...value, slug: normalizeStoreSlug(value.slug) }));

type InviteAudit = (input: {
  action: string;
  actorId: string;
  subjectId?: string;
  metadata?: Record<string, unknown>;
}) => Promise<void>;

/**
 * Invite the tenant's first admin, issue a one-time set-password link and send the branded Noname email.
 *
 * Ordering is the RFC §6.1 failure order: `provisioning.invite` does grant → human → `ORG_OWNER` → project
 * roles; only after it returns (and carries the user id in `steps.invite.detail`) does this path request the
 * ZITADEL `returnCode` link through the auth-owned issuer and enqueue the mail. So a code/mail failure can
 * never leave a live invite link for a user that has no role.
 *
 * `fresh` is whether this call created the tenant. On an idempotent **create replay**, an invite already done
 * for the same address is reported without requesting a second code or sending a second email; a failed or
 * absent invite is retried. The explicit `POST /:orgId/invite` route passes `fresh: true`: an operator calling
 * invite is an explicit resend, so it always invites, requests a fresh code (invalidating the previous one)
 * and mails again. An invite failure is reported as `status: "failed"` with no code and no mail — the tenant
 * already exists and is never lost. A code/link or mail failure after the account and roles exist keeps
 * `status: "invited"` and reports `emailQueued: false`; the operator can re-invite and the invitee can use
 * Forgot password (the account is ACTIVE).
 */
async function inviteFirstAdmin(input: {
  provisioning: ProvisioningService;
  mailer: ProvisioningInviteMailer | undefined;
  setPasswordLink: SetPasswordLinkIssuer;
  record: ProvisioningRecord;
  email: string;
  fresh: boolean;
  resolveCurrentSlug?: (orgId: string) => Promise<string | null>;
}): Promise<PlatformInviteResult> {
  const { provisioning, mailer, setPasswordLink, record, email, fresh, resolveCurrentSlug } = input;
  const prior = record.steps.invite;
  const priorDetail = prior?.detail as { userId?: unknown; email?: unknown } | undefined;
  if (!fresh && prior?.status === "done" && priorDetail?.email === email) {
    // Prior result returned, no second code and no second mail.
    const userId = invitedUserId(record);
    return { email, status: "invited", ...(userId ? { userId } : {}) };
  }

  let invited: ProvisioningRecord;
  try {
    invited = await provisioning.invite(record.orgId, email);
  } catch (cause) {
    // Grant/human/ORG_OWNER/role failure: no code and no mail are requested. The invite step and/or
    // lastError on the provisioning record carries the typed reason (e.g. INITIAL, duplicate user).
    console.warn("[onboarding] first-admin invite failed", {
      orgId: record.orgId,
      error: cause instanceof Error ? cause.name : "unknown",
    });
    return { email, status: "failed" };
  }

  // The account and its roles are complete from here on; only the link and mail remain.
  const userId = invitedUserId(invited);
  if (!userId) {
    // The invite step claimed success but carried no user id (a broken detail shape): never guess one.
    console.warn(
      "[onboarding] invite step completed without a user id; no set-password link issued",
      {
        orgId: invited.orgId,
      },
    );
    return { email, status: "invited", emailQueued: false };
  }

  // The invite link must name the **current** host: a rename through the site-domain service updates
  // settings/directory but not the provisioning record's carried slug. Resolve at invite time
  // (settings → fallback record).
  let currentSlug = invited.slug;
  if (resolveCurrentSlug) {
    try {
      const resolved = await resolveCurrentSlug(invited.orgId);
      if (resolved) {
        currentSlug = resolved;
      } else {
        console.warn(
          "[onboarding] current slug lookup returned none; using the provisioning record slug",
          { orgId: invited.orgId },
        );
      }
    } catch (cause) {
      console.warn("[onboarding] current slug lookup failed; using the provisioning record slug", {
        orgId: invited.orgId,
        error: cause instanceof Error ? cause.name : "unknown",
      });
    }
  }

  // Code/link before mail: a new code invalidates the previous one (resend), and this is the only
  // call that asks ZITADEL for a credential — never on an invite/role failure path.
  let url: string;
  try {
    const issued = await setPasswordLink.issue({
      orgId: invited.orgId,
      userId,
      slug: currentSlug,
      redirect: SET_PASSWORD_INVITE_REDIRECT,
    });
    url = issued.url;
  } catch (cause) {
    console.warn("[onboarding] set-password link issue failed; account and roles kept", {
      orgId: invited.orgId,
      error: cause instanceof Error ? cause.name : "unknown",
    });
    return { email, status: "invited", userId, emailQueued: false };
  }

  let emailQueued: boolean;
  if (!mailer) {
    // The link was still requested (a dev stack can log it with AUTH_SET_PASSWORD_LINK_LOG=1), but no
    // transport accepted a message: report not-queued explicitly instead of claiming delivery.
    console.warn(
      "[onboarding] no invite mail transport configured; set-password link not emailed",
      {
        orgId: invited.orgId,
      },
    );
    return { email, status: "invited", userId, emailQueued: false };
  }
  try {
    const sent = await mailer.sendFirstAdminSetPassword({
      orgId: invited.orgId,
      to: email,
      slug: currentSlug,
      url,
      userId,
    });
    // `queued` is the transport's acceptance, not proof of delivery: the relay can still fail
    // (e.g. no comms credentials for the sender org in dev).
    emailQueued = sent.queued;
  } catch (cause) {
    // Mail is best-effort: the account and roles exist, and the operator still sees the invite result.
    console.warn("[onboarding] first-admin set-password email failed", {
      orgId: invited.orgId,
      error: cause instanceof Error ? cause.name : "unknown",
    });
    emailQueued = false;
  }
  return { email, status: "invited", userId, emailQueued };
}

/**
 * Tenant provisioning — the single way a tenant is created.
 *
 * `POST` answers **202** with the record, never 201-with-everything-done: identity steps are external and slow, and a
 * request thread holding them open is how duplicate tenants appear on retry. The caller polls `GET …/provisioning`.
 *
 * The body **requires** `defaultLocale`: a platform-created tenant must never begin without an explicit site
 * default. `inviteeEmail` is the optional first-admin invitee; when supplied the existing `invite` runs right after
 * `start` (the IdP org already exists) and a best-effort invite email is sent. The response carries the invite result
 * beside the provisioning progress; an invite failure never removes the tenant.
 */
export function createTenantProvisioningRoutes(deps: {
  provisioning: ProvisioningService;
  audit?: InviteAudit;
  inviteMailer?: ProvisioningInviteMailer;
  /** Auth-owned `returnCode` link issuer; required so no invite path can create a user with no password link. */
  setPasswordLink: SetPasswordLinkIssuer;
  resolveCurrentSlug?: (orgId: string) => Promise<string | null>;
  /** Ensures every existing tenant's notification content type + welcome template (D-034 repair). */
  repairNotificationTemplates?: () => Promise<NotificationTemplateRepairSummary>;
  /** Starts the durable batched repair (or returns the active run) and enqueues its job. */
  startNotificationTemplateRepair?: (input: {
    actorId: string;
  }) => Promise<{ runId: string; created: boolean }>;
  /** Reads a durable repair run's progress; null when the run id is unknown. */
  getNotificationTemplateRepairRun?: (
    runId: string,
  ) => Promise<NotificationTemplateRepairRunStatus | null>;
}) {
  const {
    provisioning,
    audit,
    inviteMailer,
    setPasswordLink,
    resolveCurrentSlug,
    repairNotificationTemplates,
    startNotificationTemplateRepair,
    getNotificationTemplateRepairRun,
  } = deps;
  const routes = new Hono();

  routes.post("/", async (c) => {
    // Resolve the operator's own email (best-effort) so the optional invitee cannot be the operator:
    // D18's first-admin invitee is someone else, not a self-invite.
    const operator = await requirePlatformOperator(c, { withEmail: true });
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid tenant", details: parsed.error.flatten() }, 400);
    }

    const { inviteeEmail, ...input } = parsed.data;
    if (inviteeEmail && operator.email) {
      if (inviteeEmail.trim().toLowerCase() === operator.email.trim().toLowerCase()) {
        return c.json(
          {
            error: "Invalid tenant",
            details: {
              field: "inviteeEmail",
              message: "The first-admin invitee must not be the operator's own email",
            },
          },
          400,
        );
      }
    }
    const { record, created: isNew } = await provisioning.start({
      ...input,
      requestedBy: operator.userId,
    });
    let invite: PlatformInviteResult | undefined;
    if (inviteeEmail) {
      invite = await inviteFirstAdmin({
        provisioning,
        mailer: inviteMailer,
        setPasswordLink,
        record,
        email: inviteeEmail,
        fresh: isNew,
        resolveCurrentSlug,
      });
      await audit?.({
        action: "platform.tenant.invited",
        actorId: operator.userId,
        subjectId: record.orgId,
        metadata: {
          orgId: record.orgId,
          email: invite.email,
          status: invite.status,
          ...(invite.userId ? { userId: invite.userId } : {}),
          ...(invite.emailQueued !== undefined ? { emailQueued: invite.emailQueued } : {}),
        },
      });
    }
    const body = {
      orgId: record.orgId,
      state: record.state,
      steps: record.steps,
      ...(invite ? { invite } : {}),
    };
    // 202 for a new request (work is still running), 200 for an idempotent replay.
    if (!isNew) return ok(c, platformTenantCreateResultSchema.parse(body));
    return ok(c, platformTenantCreateResultSchema.parse(body), 202);
  });

  /** Give pre-existing tenants a provisioning record; idempotent, so it is safe to run on every deploy. */
  routes.post("/backfill", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    const result = await provisioning.backfill();
    // A maintenance run still changes state, so it gets an actor like everything else.
    await audit?.({
      action: "platform.tenants.backfilled",
      actorId: operator.userId,
      metadata: { examined: result.examined, created: result.created },
    });
    return ok(c, result);
  });

  /** Repair tenants provisioned before notification-template defaults existed (D-034); idempotent. */
  routes.post("/notification-templates/repair", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!repairNotificationTemplates) {
      return c.json({ error: "Notification-template repair is not configured" }, 503);
    }
    const result = await repairNotificationTemplates();
    await audit?.({
      action: "platform.tenants.notification_templates_repaired",
      actorId: operator.userId,
      // Bounded summary: counts only. The per-tenant rows are already in the response for a small
      // synchronous estate; an audit row must not grow with the estate.
      metadata: {
        examined: result.examined,
        skipped: result.skipped,
        ensured: result.ensured,
        failed: result.failed,
        noRecord: result.noRecord,
      },
    });
    return ok(c, notificationTemplateRepairSummarySchema.parse(result));
  });

  /**
   * Start the durable batched repair (D-034 residual b): 202 with the run id, never the estate walk
   * in the request. A double click while a run is queued/running returns that same run.
   */
  routes.post("/notification-templates/repair-runs", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!startNotificationTemplateRepair) {
      return c.json({ error: "Notification-template repair runs are not configured" }, 503);
    }
    const started = await startNotificationTemplateRepair({ actorId: operator.userId });
    await audit?.({
      action: "platform.tenants.notification_templates_repair_started",
      actorId: operator.userId,
      metadata: { runId: started.runId, reused: !started.created },
    });
    return ok(c, notificationTemplateRepairRunStartSchema.parse({ runId: started.runId }), 202);
  });

  /** Progress of one durable repair run: durable counts/cursor/state, read from the run row. */
  routes.get("/notification-templates/repair-runs/:runId", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!getNotificationTemplateRepairRun) {
      return c.json({ error: "Notification-template repair runs are not configured" }, 503);
    }
    const runId = c.req.param("runId");
    if (!z.string().uuid().safeParse(runId).success) {
      return c.json({ error: "No such notification-template repair run" }, 404);
    }
    const run = await getNotificationTemplateRepairRun(runId);
    if (!run) return c.json({ error: "No such notification-template repair run" }, 404);
    return ok(c, notificationTemplateRepairRunStatusSchema.parse(run));
  });

  /** Offboard: leave the promotable set, then revoke the credential. */
  routes.post("/:orgId/offboard", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    return ok(c, await provisioning.offboard(c.req.param("orgId")));
  });

  routes.get("/:orgId/provisioning", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;

    const record = await provisioning.get(c.req.param("orgId"));
    if (!record) return c.json({ error: "No provisioning record for this tenant" }, 404);
    return ok(c, record);
  });

  /**
   * Invite the tenant's first human admin. Separate from creation on purpose: the org must exist first, and the
   * customer chooses when their admin arrives. Answers the invite result (status/user/email queued), never the
   * provisioning record: the invite is one step, not the whole run. This is an explicit operator action, so it
   * always sends a fresh invite email even when the same address was already invited (a resend); only an
   * idempotent *create* replay suppresses the mail.
   */
  routes.post("/:orgId/invite", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    const parsed = z
      .object({ email: z.string().email() })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: "Invalid invite", details: parsed.error.flatten() }, 400);

    const orgId = c.req.param("orgId");
    const record = await provisioning.get(orgId);
    if (!record) return c.json({ error: "No provisioning record for this tenant" }, 404);
    const invite = await inviteFirstAdmin({
      provisioning,
      mailer: inviteMailer,
      setPasswordLink,
      record,
      email: parsed.data.email,
      fresh: true,
      resolveCurrentSlug,
    });
    await audit?.({
      action: "platform.tenant.invited",
      actorId: operator.userId,
      subjectId: orgId,
      metadata: {
        orgId,
        email: invite.email,
        status: invite.status,
        ...(invite.userId ? { userId: invite.userId } : {}),
        ...(invite.emailQueued !== undefined ? { emailQueued: invite.emailQueued } : {}),
      },
    });
    return ok(c, platformInviteResultSchema.parse(invite));
  });
  return routes;
}

/**
 * Platform **operator** identity — the human who uses the console.
 *
 * Until this existed the platform org held three service accounts and no person, so a console would have been a
 * locked room: every route behind it requires `platform_operator` on a platform-org member.
 */
export function createPlatformOperatorRoutes(deps: {
  invite: (input: { email: string }) => Promise<{ userId: string }>;
}) {
  const routes = new Hono();

  routes.post("/invite", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    const parsed = z
      .object({ email: z.string().email() })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: "Invalid invite", details: parsed.error.flatten() }, 400);
    return ok(c, await deps.invite({ email: parsed.data.email }));
  });

  return routes;
}
