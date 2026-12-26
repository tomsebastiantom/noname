import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";
import { siteLocaleTagSchema } from "./site-locales";

/**
 * The tenant's public boot surface (CON-01): the slug→org resolution and the boot document the browser loads.
 *
 * Shapes transcribed from `TenantBootstrap`/`TenantManifest` (the client's `catalog-loader` already consumes this document) and from the resolve route, which answers either a
 * resolved tenant or the platform host. `private` is the tenant's own Module-Federation remote: published to the browser that must load it, so it belongs in the contract
 * rather than behind a cast.
 */

/** The signature the client verifies before registering a remote (EXT-02): a pack not signed by a trusted key is not loaded. */
export const catalogPackSignatureSchema = z.object({
  keyId: z.string(),
  value: z.string(),
});

/** The tenant's own component bundle, as `CatalogManifestRemote` defines it: a signed, hash-addressed remote. */
export const catalogRemoteSchema = z.object({
  name: z.string(),
  url: z.string(),
  hash: z.string(),
  version: z.union([z.number(), z.string()]),
  signature: catalogPackSignatureSchema.optional(),
});

export const tenantManifestSchema = z.object({
  platform: z.object({ version: z.string(), hash: z.string() }),
  extensions: z.array(z.string()),
  private: catalogRemoteSchema.optional(),
});

/** The boot document: the manifest plus the rotatable public key. Response-only — the key is never stored on the manifest. */
export const tenantBootstrapSchema = tenantManifestSchema.extend({
  publishableKey: z.string().nullable(),
});

/**
 * Resolving a host to a tenant: the platform host answers `platform: true`, a tenant answers
 * `orgId`/`slug`. `servable` is the public-site readiness decision (directory ready + explicit site
 * default); `orgId` resolution itself never depends on it, so admin/login/proxy keep working while a
 * tenant is not ready. The platform host is always servable.
 */
export const tenantResolveSchema = z.object({
  orgId: z.string(),
  slug: z.string(),
  platform: z.boolean().optional(),
  servable: z.boolean(),
});

/**
 * The tenant's public identity — the slug that becomes its storefront hostname.
 *
 * `slug: null` is a real answer, not an error: an org can exist before it has ever claimed a site
 * (the settings document is created with `slug: null`), and the admin surface has to say that.
 */
export const siteDomainSchema = z.object({
  orgId: z.string(),
  slug: z.string().nullable(),
});

/**
 * The body the tenant admin surface sends. **Strict**, deliberately: the tenant-scoped route derives the
 * target org from the authenticated request, so an `orgId` in this body is not ignored — it is refused.
 * Strict is what makes "refused" visible at the contract boundary instead of a silently stripped field.
 */
export const siteDomainChangeSchema = z
  .object({
    slug: z.string().min(1).max(63),
  })
  .strict();

export const tenantRouteTable = {
  bootstrap: {
    method: "GET",
    path: "/api/tenants/:id/bootstrap",
    response: tenantBootstrapSchema,
  },
  resolve: { method: "GET", path: "/api/tenants/resolve/:slug", response: tenantResolveSchema },
  domain: { method: "GET", path: "/api/tenants/domain", response: siteDomainSchema },
  changeDomain: { method: "PUT", path: "/api/tenants/domain", response: siteDomainSchema },
} as const;

/**
 * The platform operator's override: the same read/change, addressed at another tenant.
 *
 * It is a **separate** route rather than a flag on the tenant route because the authority is different:
 * the tenant route can only ever act on the caller's own org, and this one requires a platform operator.
 */
export const platformTenantDomainRouteTable = {
  read: {
    method: "GET",
    path: "/api/platform/tenants/:orgId/domain",
    response: siteDomainSchema,
  },
  change: {
    method: "PUT",
    path: "/api/platform/tenants/:orgId/domain",
    response: siteDomainSchema,
  },
} as const;

/**
 * The edge's slug-cache invalidation, called by the API when a site's slug changes.
 *
 * The caller names **slugs**, never cache keys: the edge owns `slug:<slug>` (`workers/src/cache.ts`),
 * so the key format cannot drift between the process that writes the entry and the process that
 * invalidates it. `purged` is the list of keys actually deleted, which is what the caller records.
 */
export const slugCachePurgeRequestSchema = z.object({
  slugs: z.array(z.string().min(1).max(63)).min(1).max(10),
});

export const slugCachePurgeSchema = z.object({
  purged: z.array(z.string()),
});

export const slugCachePurgeRoute = {
  method: "POST",
  path: "/internal/cache/slug-invalidate",
} as const;

/**
 * The identity the API signs as when it invalidates the edge cache.
 *
 * Distinct and non-empty on purpose: the edge accepts only this exact org/user pair (plus a `role`
 * that is the body digest), so a captured edge→origin user signature — which names a real org and
 * user — cannot be replayed into a cache purge. The values are signed; they are not a secret.
 */
export const slugCachePurgeServiceIdentity = { orgId: "internal", userId: "api" } as const;

/**
 * Self-serve signup (G3): the public path from "I want a store" to "my store exists".
 *
 * The contract is deliberately small and its **success** shape is constant. `POST /api/signup` answers
 * `{ status: "pending_email" }` for every accepted request — a new address, an address that already owns a
 * site, and a repeat of the same request are indistinguishable from the response. That is what makes the
 * endpoint safe to publish: an attacker learning "this email has an account" from a 202 would be an
 * enumeration oracle, so the response carries no `sent`/`exists` flag and the mailbox is the only place
 * the outcome is revealed (that is the documented flow).
 *
 * The *failures* are explicit and coded. The full set is enumerated here because a client that branches on codes
 * needs one list, and a list that drifts is worse than none:
 *
 * - `SIGNUP_INVALID_EMAIL`, `SIGNUP_INVALID_SLUG`, `SIGNUP_SLUG_RESERVED` — the caller's own input, fixable;
 * - `SIGNUP_INVALID_LOCALE` — the chosen site default is missing or not a supported site locale (`details.field = "defaultLocale"`);
 * - `SIGNUP_INVALID_REQUEST` — the body is not the signup shape at all (malformed JSON, missing/extra keys, an
 *   invalid email or slug shape): a shape failure on `defaultLocale` alone answers `SIGNUP_INVALID_LOCALE` instead;
 * - `SIGNUP_SLUG_TAKEN` — a resource that is public anyway (a slug is a hostname);
 * - `SIGNUP_RATE_LIMITED` — actionable ("wait"), with `details.retryAfterSeconds` and a `Retry-After` header;
 * - `SIGNUP_INVALID_TOKEN` — an unknown, expired or already-spent verification link (one answer for all three;
 *   distinguishing them would tell a caller whether a token they guessed ever existed);
 * - `SIGNUP_UNVERIFIED` — a status/retry token whose mailbox is not proven yet;
 * - `SIGNUP_SUPERSEDED` — the claim lost its reservation to a newer signup for the same address (reachable from
 *   `retry`, not from `verify`: the CAS re-establishes the reservation atomically);
 * - `SIGNUP_NOT_RETRYABLE` — a retry on a signup that is already running or done;
 * - `SIGNUP_PROVISIONING_UNAVAILABLE` — the tenant could not be started; `details.statusToken` is carried so the
 *   caller can poll and retry instead of starting a second claim.
 *
 * Email existence is never one of them: an address that already owns a site gets the same 202 as a new one.
 */
export const SIGNUP_STATUSES = [
  /** Request recorded; the verification email is the only way forward. */
  "pending_email",
  /** The mailbox is proven, the tenant is not created yet (a failed first attempt stays here). */
  "verified",
  /** The tenant org exists and the provisioning queue is running the steps. */
  "provisioning",
  /** Every provisioning step is done: the storefront can render. */
  "ready",
  /** A step failed; `POST /api/signup/retry` resumes it. */
  "failed",
] as const;

export const signupStatusSchema = z.enum(SIGNUP_STATUSES);

/**
 * The ordered provisioning-step vocabulary for the current signup status payload (v2).
 *
 * `notification_templates` is the shared notification content type + published welcome template (D-034); it runs
 * after `site_locale` and before `invite`. The legacy v1 list is frozen and negotiated separately
 * (`SIGNUP_STATUS_STEPS`) so a still-open old client never sees a name its closed schema cannot parse.
 */
export const SIGNUP_PROVISIONING_STEP_NAMES = [
  "directory",
  "identity",
  "eval_account",
  "layouts",
  "site_locale",
  "notification_templates",
  "invite",
] as const;
export type SignupProvisioningStepName = (typeof SIGNUP_PROVISIONING_STEP_NAMES)[number];

/**
 * Step-vocabulary negotiation for `GET /api/signup/status`.
 *
 * Absent/`v1` answers the legacy six-step list; `v2` answers `SIGNUP_PROVISIONING_STEP_NAMES`. New clients always
 * request `v2`; an old client (which sends no `steps`) and an old server (which ignores it) both keep working.
 */
export const SIGNUP_STATUS_STEPS = { query: "steps", legacy: "v1", current: "v2" } as const;
export const signupStatusStepsSchema = z.enum([
  SIGNUP_STATUS_STEPS.legacy,
  SIGNUP_STATUS_STEPS.current,
]);
export type SignupStatusSteps = z.infer<typeof signupStatusStepsSchema>;

/**
 * One line of provisioning progress, safe to show: the step name and whether it is done.
 *
 * The name is an open enum on purpose (Stripe API guidance): a client handling an unknown future step name is better
 * than one whose whole status/retry response fails validation after a server deploy. The status stays closed.
 */
export const signupProvisioningStepSchema = z.object({
  name: z.string().min(1),
  status: z.enum(["pending", "done", "failed", "unknown"]),
});

/**
 * The self-serve signup body. `defaultLocale` is the tenant's explicit public-site default: it is a
 * supported site locale (canonicalized here) and is required — a tenant is never created with an
 * implicit `en-US`. Unknown extra keys are refused so a caller cannot smuggle an org id or locale
 * alias past the contract.
 */
export const signupRequestSchema = z
  .object({
    email: z.string().trim().email(),
    slug: z.string().trim().min(1).max(63),
    defaultLocale: siteLocaleTagSchema,
  })
  .strict();

/** Constant on purpose — see the note above the statuses. */
export const signupRequestResultSchema = z.object({
  status: z.literal("pending_email"),
});

export const signupVerifySchema = z.object({
  token: z.string().min(16).max(200),
});

export const signupVerifyResultSchema = z.object({
  status: signupStatusSchema,
  slug: z.string(),
  /**
   * The bearer for `GET /api/signup/status` and `POST /api/signup/retry`.
   *
   * It is not the verification token: that one proves an email and is spent by the verification, while polling
   * happens after it. It names no email and no tenant data beyond the slug the caller already chose.
   */
  statusToken: z.string(),
  /**
   * Where to sign in once the site is ready — the tenant's own admin sign-in URL
   * (`{storeOrigin}/login?redirect=%2Fadmin`), so the first admin lands on the dashboard.
   */
  loginUrl: z.string(),
});

export const signupStatusResultSchema = z.object({
  status: signupStatusSchema,
  slug: z.string(),
  steps: z.array(signupProvisioningStepSchema),
  /**
   * The tenant's admin sign-in URL (`{storeOrigin}/login?redirect=%2Fadmin`); present from the moment
   * the tenant org exists. The `redirect` target is the admin dashboard, not the storefront.
   */
  loginUrl: z.string(),
  /**
   * An aggregate code for a failed setup, never a provider message: the IdP's text can name other tenants, keys or
   * endpoints, and this endpoint is anonymous.
   *
   * `provisioning_failed` is a step that failed; `provisioning_stalled` is a run that stopped moving (a dead
   * worker, nobody reclaimed it). The **action is the same** — retry — and the shipped UI renders one message for
   * both, deliberately: the distinction exists so the cause is recorded on the row (and in `failureCode`) and a
   * richer surface can word it later, not so the copy forks today.
   */
  failure: z.enum(["provisioning_failed", "provisioning_stalled"]).nullable(),
});

export const signupSlugResultSchema = z.object({
  slug: z.string(),
  available: z.boolean(),
  reason: z.enum(["taken", "reserved", "invalid"]).nullable(),
});

export const tenantSignupRouteTable = {
  request: { method: "POST", path: "/api/signup", response: signupRequestResultSchema },
  verify: { method: "POST", path: "/api/signup/verify", response: signupVerifyResultSchema },
  status: { method: "GET", path: "/api/signup/status", response: signupStatusResultSchema },
  retry: { method: "POST", path: "/api/signup/retry", response: signupVerifyResultSchema },
  slug: { method: "GET", path: "/api/signup/slug", response: signupSlugResultSchema },
} as const;

export type SignupStatusDto = z.infer<typeof signupStatusSchema>;
export type SignupRequestDto = z.infer<typeof signupRequestSchema>;
export type SignupVerifyResultDto = z.infer<typeof signupVerifyResultSchema>;
export type SignupStatusResultDto = z.infer<typeof signupStatusResultSchema>;
export type SignupSlugResultDto = z.infer<typeof signupSlugResultSchema>;
export type SignupProvisioningStepDto = z.infer<typeof signupProvisioningStepSchema>;

/** One installed extension row as the catalog API returns it (dates on the wire are ISO strings). */
export const extensionInstallDtoSchema = z.object({
  orgId: z.string(),
  name: z.string(),
  version: z.string(),
  enabled: z.boolean(),
  config: z.record(z.string(), z.unknown()),
  revision: z.number().int(),
  installedAt: z.string(),
  updatedAt: z.string(),
  updatedBy: z.string().nullable(),
});
export const extensionInstallsPageDtoSchema = cursorPageSchema(extensionInstallDtoSchema);
export const extensionInstallsQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);
export const extensionInstallRouteTable = {
  list: {
    method: "GET",
    path: "/api/catalog/extensions",
    query: extensionInstallsQuerySchema,
    response: extensionInstallsPageDtoSchema,
  },
  enable: { method: "POST", path: "/api/catalog/extensions/:name/enable" },
  disable: { method: "POST", path: "/api/catalog/extensions/:name/disable" },
} as const;

/** Fill a tenant path's parameters, encoding each. */
export function tenantPath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}

export type TenantBootstrapDto = z.infer<typeof tenantBootstrapSchema>;
export type TenantResolveDto = z.infer<typeof tenantResolveSchema>;
export type SiteDomainDto = z.infer<typeof siteDomainSchema>;
export type SiteDomainChangeBody = z.infer<typeof siteDomainChangeSchema>;
export type SlugCachePurgeResult = z.infer<typeof slugCachePurgeSchema>;
