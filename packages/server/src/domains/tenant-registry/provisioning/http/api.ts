import { PERMISSIONS } from "@noname/auth";
import { isReservedStoreSlug, isValidStoreSlug } from "@noname/shared";
import { Hono } from "hono";
import { z } from "zod";
import { ok } from "../../../../kernel/http/respond";
import { PLATFORM_HOST_SLUG } from "../../../../platform/site-id";
import { requirePlatformOperator } from "../../../auth/http/middleware";
import type { ProvisioningService } from "../ports";

const createSchema = z.object({
  /** Optional: when omitted the org is created from the slug. */
  orgId: z.string().min(1).optional(),
  slug: z
    .string()
    // One shape rule, the one the settings write uses: the old local regex here allowed `a--b`,
    // which the write path then rejected, so provisioning could create a tenant that could not save.
    .refine(isValidStoreSlug, "lowercase, digits and single dashes; 1–63 characters")
    // …and the claimability rule, for the same reason: `admin` is a valid shape but not a tenant,
    // and the settings write refuses it. Creation must not accept a slug the tenant could never save.
    .refine((value) => !isReservedStoreSlug(value), "reserved for platform infrastructure")
    // The same constant the tenant admin route and the resolver use: one spelling of the reservation.
    .refine(
      (value) => value !== PLATFORM_HOST_SLUG,
      `\`${PLATFORM_HOST_SLUG}\` is reserved for the operator console`,
    ),
  /** Same key twice must not create two tenants. Callers pass something stable, e.g. the request id. */
  idempotencyKey: z.string().min(8).max(200),
  seed: z.boolean().optional(),
});

/**
 * Tenant provisioning — the single way a tenant is created.
 *
 * `POST` answers **202** with the record, never 201-with-everything-done: identity steps are external and slow, and a
 * request thread holding them open is how duplicate tenants appear on retry. The caller polls `GET …/provisioning`.
 */
export function createTenantProvisioningRoutes(
  provisioning: ProvisioningService,
  audit?: (input: {
    action: string;
    actorId: string;
    metadata?: Record<string, unknown>;
  }) => Promise<void>,
) {
  const routes = new Hono();

  routes.post("/", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid tenant", details: parsed.error.flatten() }, 400);
    }

    const { record, created: isNew } = await provisioning.start({
      ...parsed.data,
      requestedBy: operator.userId,
    });
    const body = { orgId: record.orgId, state: record.state, steps: record.steps };
    // 202 for a new request (work is still running), 200 for an idempotent replay.
    if (!isNew) return ok(c, body);
    return c.json({ data: body }, 202);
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
   * customer chooses when their admin arrives. `state=ready` means machine-ready; this step is what makes the tenant
   * usable by people.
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

    const record = await provisioning.invite(c.req.param("orgId"), parsed.data.email);
    return ok(c, record);
  });
  return routes;
}

/**
 * Platform **operator** identity — the human who uses the console.
 *
 * Until this existed the platform org held three machine accounts and no person, so a console would have been a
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
