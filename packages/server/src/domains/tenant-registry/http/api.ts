import { PERMISSIONS } from "@noname/auth";
import {
  type PurgeStateDto,
  siteDomainChangeSchema,
  siteDomainSchema,
  siteLocaleMigrationPreviewQuerySchema,
  siteLocaleMigrationPreviewSchema,
  siteLocaleMigrationRequestSchema,
  siteLocaleSettingsDtoSchema,
  siteLocaleSettingsUpdateSchema,
  tenantPurgeRouteTable,
} from "@noname/contracts";
import { Hono } from "hono";
import { z } from "zod";
import { parseWire } from "../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import { requirePlatformOperator } from "../../auth/http/middleware";
import type {
  TenantDirectoryService,
  TenantLocaleSettingsPort,
  TenantSiteDomainPort,
} from "../ports";
import { PROVISIONING_STATES } from "../provisioning/schema";
import { TENANT_STATUSES } from "../schema";

const listQuery = z.object({
  status: z.enum(TENANT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const upsertSchema = z.object({
  orgId: z.string().min(1),
  slug: z.string().min(1),
  status: z.enum(TENANT_STATUSES).optional(),
  plan: z.string().nullable().optional(),
  region: z.string().nullable().optional(),
  excludedReason: z.string().nullable().optional(),
  isPlatform: z.boolean().optional(),
  // Explicit, because a tenant is not "ready" just because a row exists: onboarding passes
  // "pending", the backfill of an already-provisioned org passes "ready".
  provisioningState: z.enum(PROVISIONING_STATES).optional(),
});

/**
 * Platform-only tenant inventory.
 *
 * Every route passes `requirePlatformOperator`: the platform org, the `platform_operator` role, and — because a
 * service account's roles are not in the token — server-side grant resolution. Tenant admins get 403 here; the
 * tenant-facing `/api/tenants/*` routes stay as they are.
 */
/** Everything the directory routes may call, named once. Eight positional parameters invited silent swaps. */
export interface TenantDirectoryRouteDeps {
  verdict?: (input: { orgId: string; checksVersion?: string | null }) => Promise<{
    status: "pass" | "block" | "unverified" | "missing";
    reason?: string;
  }>;
  rollback?: (input: { orgId: string; actorId: string }) => Promise<unknown>;
  softDelete?: (input: { orgId: string; actorId: string }) => Promise<{ status: string }>;
  purge?: (input: {
    orgId: string;
    actorId: string;
  }) => Promise<{ purged: boolean; state: unknown }>;
  /** Purge progress, including whether the tenant row still exists (SRV-ID-07). */
  purgeStatus?: (input: { orgId: string }) => Promise<PurgeStatusView>;
  history?: (input: { orgId: string; limit?: number }) => Promise<unknown[]>;
  acknowledge?: (input: {
    orgId: string;
    releaseId: string;
    reason: string;
    checksVersion?: string;
    actorId: string;
  }) => Promise<{ recorded: true }>;
  /** The tenant's public site identity, for the platform operator's override. */
  domain?: TenantSiteDomainPort;
  /** The tenant's locale registry and default-locale migration, for the platform operator's override. */
  locales?: TenantLocaleSettingsPort;
}

/**
 * The status answer. Three cases, not one: the row exists (a purge may be pending/running/failed), or the row is gone and the platform
 * audit says it was purged, or there is no record at all. A single null made the last two indistinguishable.
 */
export interface PurgeStatusView {
  tenant: "present" | "purged" | "unknown";
  /** The contract's shape, not a restatement of it. */
  state: PurgeStateDto | null;
}

export function createTenantDirectoryRoutes(
  directory: TenantDirectoryService,
  deps: TenantDirectoryRouteDeps = {},
) {
  const routes = new Hono();

  routes.get("/", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_READ)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const parsed = listQuery.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "Invalid query", details: parsed.error.flatten() }, 400);
    }
    const tenants = await directory.list({
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
      excludePlatform: true,
      ...(parsed.data.limit ? { limit: parsed.data.limit } : {}),
    });
    return ok(c, { tenants });
  });

  routes.get("/:orgId", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_READ)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const entry = await directory.get(c.req.param("orgId"));
    if (!entry) return c.json({ error: "Unknown tenant" }, 404);
    return ok(c, entry);
  });

  /** Accept an `unverified` verdict: recorded as evidence, never as a pass. */
  routes.post("/:orgId/verdict/ack", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    const body = await c.req.json().catch(() => null);
    const parsed = z
      .object({
        releaseId: z.string().min(1),
        reason: z.string().min(3),
        checksVersion: z.string().optional(),
      })
      .safeParse(body);
    if (!parsed.success)
      return c.json({ error: "Invalid acknowledgement", details: parsed.error.flatten() }, 400);
    if (!deps.acknowledge)
      return c.json({ error: "Verdict acknowledgement is not configured" }, 503);
    await deps.acknowledge({
      ...parsed.data,
      orgId: c.req.param("orgId"),
      actorId: operator.userId,
    });
    return ok(c, { acknowledged: true });
  });

  /**
   * Roll a tenant back to its previous release.
   *
   * `pointer.rollback` already takes an explicit org, so this is a guarded route rather than new logic — the only
   * thing that was missing was a platform-scoped way to name the tenant.
   */
  routes.post("/:orgId/rollback", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.rollback) return c.json({ error: "Rollback is not configured" }, 503);
    return ok(c, await deps.rollback({ orgId: c.req.param("orgId"), actorId: operator.userId }));
  });

  /**
   * Soft delete: the tenant leaves the console but its rows stay for the retention window, so a mistaken delete is
   * recoverable and the erasure can still be proven later. Irreversible removal is `purge`, below.
   */
  routes.delete("/:orgId", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.softDelete) return c.json({ error: "Delete is not configured" }, 503);
    return ok(c, await deps.softDelete({ orgId: c.req.param("orgId"), actorId: operator.userId }));
  });

  /**
   * Purge: removes the tenant's inventory and provisioning rows and deletes its IdP org.
   *
   * Only allowed once the tenant is `deleted` — offboarding revokes, delete hides, purge removes. The audit row is
   * written to the **platform** stream because the tenant's own stream is what disappears.
   */
  routes.post("/:orgId/purge", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.purge) return c.json({ error: "Purge is not configured" }, 503);
    // `state` tells a caller "finished" from "started, resume me" — the difference the old `{ purged }` could not express.
    const result = await deps.purge({ orgId: c.req.param("orgId"), actorId: operator.userId });
    return ok(c, parseWire(tenantPurgeRouteTable.command.response, result, "tenant purge"));
  });

  /** Purge progress: which step a purge reached, its last error and timestamps. */
  routes.get("/:orgId/purge", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_READ)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.purgeStatus) return c.json({ error: "Purge status is not configured" }, 503);
    const status = await deps.purgeStatus({ orgId: c.req.param("orgId") });
    // Three cases, not one: a row with its state, a row removed by a purge (the platform audit says so), and no record at all — the
    // last is a 404, because answering 200 with `null` made "never started" and "already gone" indistinguishable (SRV-ID-07).
    if (status.tenant === "unknown") return notFound(c);
    return ok(c, parseWire(tenantPurgeRouteTable.status.response, status, "tenant purge status"));
  });

  /** The tenant's release history, read from its own audit stream. */
  routes.get("/:orgId/history", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_READ)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.history) return c.json({ error: "History is not configured" }, 503);
    return ok(c, await deps.history({ orgId: c.req.param("orgId"), limit: 50 }));
  });

  routes.get("/:orgId/verdict", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_READ)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.verdict) return c.json({ error: "Verdict lookup is not configured" }, 503);

    const entry = await directory.get(c.req.param("orgId"));
    if (!entry) return c.json({ error: "Unknown tenant" }, 404);

    const checksVersion = c.req.query("checksVersion")?.trim() || null;
    const result = await deps.verdict({ orgId: entry.orgId, checksVersion });
    return ok(c, { orgId: entry.orgId, checksVersion, ...result });
  });

  /** Create or update a directory row. Used by onboarding and by the backfill of existing orgs. */
  routes.put("/:orgId", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const parsed = upsertSchema.safeParse({
      ...(await c.req.json().catch(() => null)),
      orgId: c.req.param("orgId"),
    });
    if (!parsed.success) {
      return c.json({ error: "Invalid tenant", details: parsed.error.flatten() }, 400);
    }
    return ok(c, await directory.upsert(parsed.data));
  });

  /**
   * The platform operator's override: read another tenant's site slug.
   *
   * Read from the settings document, not from `GET /:orgId`: the directory row's slug is a projection
   * of the current public host (kept in step by the same service, and what its unique index frees on a
   * rename), while the settings document is what the edge resolves. Reading the authority avoids a
   * console that disagrees with the edge for the length of a write.
   *
   * The target must be a real, non-deleted tenant: every other platform route 404s an unknown org, and
   * a rename must not be the exception that creates a settings row for a typo.
   */
  routes.get("/:orgId/domain", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_READ)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.domain) return c.json({ error: "Site domain is not configured" }, 503);

    const orgId = c.req.param("orgId");
    const entry = await directory.get(orgId);
    if (!entry || entry.status === "deleted") return c.json({ error: "Unknown tenant" }, 404);
    return ok(c, parseWire(siteDomainSchema, await deps.domain.read(orgId), "site domain"));
  });

  /**
   * The platform operator's override: rename another tenant's site.
   *
   * The platform org is the one place cross-tenant authority lives, so this is the only route that may
   * name a target other than the caller's own org — and it is gated on the platform write permission.
   * The same service as the tenant route runs, so validation, uniqueness, audit and the edge purge are
   * not re-implemented (and cannot drift) here.
   */
  routes.put("/:orgId/domain", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.domain) return c.json({ error: "Site domain is not configured" }, 503);

    const orgId = c.req.param("orgId");
    const entry = await directory.get(orgId);
    if (!entry || entry.status === "deleted") return c.json({ error: "Unknown tenant" }, 404);

    const parsed = siteDomainChangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid site domain", details: parsed.error.flatten() }, 400);
    }

    const changed = await deps.domain.change({
      orgId,
      actorOrgId: getOrgId(c),
      slug: parsed.data.slug,
      actorId: operator.userId,
      actorType: "user",
      via: "platform",
    });
    return ok(c, parseWire(siteDomainSchema, changed.domain, "site domain"));
  });

  routes.get("/:orgId/locales", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_READ)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.locales) return c.json({ error: "Site locales are not configured" }, 503);
    const orgId = c.req.param("orgId");
    const entry = await directory.get(orgId);
    if (!entry || entry.status === "deleted") return c.json({ error: "Unknown tenant" }, 404);
    return ok(
      c,
      parseWire(siteLocaleSettingsDtoSchema, await deps.locales.read(orgId), "site locales"),
    );
  });

  routes.put("/:orgId/locales", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.locales) return c.json({ error: "Site locales are not configured" }, 503);
    const orgId = c.req.param("orgId");
    const entry = await directory.get(orgId);
    if (!entry || entry.status === "deleted") return c.json({ error: "Unknown tenant" }, 404);
    const parsed = siteLocaleSettingsUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid locale settings", details: parsed.error.flatten() }, 400);
    }
    return ok(
      c,
      parseWire(
        siteLocaleSettingsDtoSchema,
        await deps.locales.update(orgId, parsed.data),
        "site locales",
      ),
    );
  });

  routes.get("/:orgId/locales/default-locale/preview", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_READ)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.locales) return c.json({ error: "Site locales are not configured" }, 503);
    const orgId = c.req.param("orgId");
    const entry = await directory.get(orgId);
    if (!entry || entry.status === "deleted") return c.json({ error: "Unknown tenant" }, 404);
    const parsed = siteLocaleMigrationPreviewQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "Invalid default locale", details: parsed.error.flatten() }, 400);
    }
    return ok(
      c,
      parseWire(
        siteLocaleMigrationPreviewSchema,
        await deps.locales.previewDefaultLocale(orgId, parsed.data.defaultLocale),
        "locale migration preview",
      ),
    );
  });

  routes.post("/:orgId/locales/default-locale/migrate", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (!deps.locales) return c.json({ error: "Site locales are not configured" }, 503);
    const orgId = c.req.param("orgId");
    const entry = await directory.get(orgId);
    if (!entry || entry.status === "deleted") return c.json({ error: "Unknown tenant" }, 404);
    const parsed = siteLocaleMigrationRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid locale migration", details: parsed.error.flatten() }, 400);
    }
    return ok(
      c,
      parseWire(
        siteLocaleSettingsDtoSchema,
        await deps.locales.migrateDefaultLocale(orgId, parsed.data),
        "site locales",
      ),
    );
  });

  return routes;
}
