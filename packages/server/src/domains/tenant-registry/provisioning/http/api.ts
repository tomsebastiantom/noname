import { PERMISSIONS } from "@noname/auth";
import {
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
import { requirePlatformOperator } from "../../../auth/http/middleware";
import type { ProvisioningInviteMailer, ProvisioningRecord, ProvisioningService } from "../ports";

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

function userIdFromInviteStep(record: ProvisioningRecord): string | undefined {
  const detail = record.steps.invite?.detail as { userId?: unknown } | undefined;
  return typeof detail?.userId === "string" ? detail.userId : undefined;
}

/**
 * Invite the tenant's first admin and send the best-effort invite email.
 *
 * `fresh` is whether this call created the tenant. On an idempotent **create replay**, an invite
 * already done for the same address is reported without sending a second email; a failed or absent
 * invite is retried. The explicit `POST /:orgId/invite` route passes `fresh: true`: an operator
 * calling invite is an explicit (re)send, so it always invites and mails. Any invite failure is
 * reported as `status: "failed"` — the tenant already exists and is never lost because the invite or
 * its mail failed.
 */
async function inviteFirstAdmin(
  provisioning: ProvisioningService,
  mailer: ProvisioningInviteMailer | undefined,
  record: ProvisioningRecord,
  email: string,
  fresh: boolean,
  resolveCurrentSlug?: (orgId: string) => Promise<string | null>,
): Promise<PlatformInviteResult> {
  const prior = record.steps.invite;
  const priorDetail = prior?.detail as { userId?: unknown; email?: unknown } | undefined;
  if (!fresh && prior?.status === "done" && priorDetail?.email === email) {
    const userId = userIdFromInviteStep(record);
    return { email, status: "invited", ...(userId ? { userId } : {}) };
  }
  try {
    const invited = await provisioning.invite(record.orgId, email);
    const userId = userIdFromInviteStep(invited);
    let emailQueued: boolean | undefined;
    if (mailer) {
      // The invite link must name the **current** host: a rename through the site-domain service
      // updates settings/directory but not the provisioning record's carried slug. Resolve at invite
      // time (settings → fallback record).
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
          console.warn(
            "[onboarding] current slug lookup failed; using the provisioning record slug",
            {
              orgId: invited.orgId,
              error: cause instanceof Error ? cause.name : "unknown",
            },
          );
        }
      }
      try {
        const sent = await mailer.sendFirstAdminInvite({
          to: email,
          slug: currentSlug,
          loginUrl: mailer.loginUrl(currentSlug),
        });
        // `queued` is the transport's acceptance, not proof of delivery: the relay can still fail
        // (e.g. no comms credentials for the sender org in dev).
        emailQueued = sent.queued;
      } catch (cause) {
        // Mail is best-effort: the account exists, and the operator still sees the invite result.
        console.warn("[onboarding] first-admin invite email failed", {
          orgId: invited.orgId,
          error: cause instanceof Error ? cause.name : "unknown",
        });
        emailQueued = false;
      }
    } else {
      // An invite was attempted but no mail transport is wired: report not-queued explicitly rather
      // than leaving `emailQueued` absent (which means "no mail attempted" on a failed/replayed invite).
      emailQueued = false;
    }
    return {
      email,
      status: "invited",
      ...(userId ? { userId } : {}),
      ...(emailQueued !== undefined ? { emailQueued } : {}),
    };
  } catch (cause) {
    console.warn("[onboarding] first-admin invite failed", {
      orgId: record.orgId,
      error: cause instanceof Error ? cause.name : "unknown",
    });
    return { email, status: "failed" };
  }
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
export function createTenantProvisioningRoutes(
  provisioning: ProvisioningService,
  audit?: InviteAudit,
  inviteMailer?: ProvisioningInviteMailer,
  resolveCurrentSlug?: (orgId: string) => Promise<string | null>,
) {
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
      invite = await inviteFirstAdmin(
        provisioning,
        inviteMailer,
        record,
        inviteeEmail,
        isNew,
        resolveCurrentSlug,
      );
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
    const invite = await inviteFirstAdmin(
      provisioning,
      inviteMailer,
      record,
      parsed.data.email,
      true,
      resolveCurrentSlug,
    );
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
