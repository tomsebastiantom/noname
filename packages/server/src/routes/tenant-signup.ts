import type { Hono } from "hono";
import type { NotificationsService } from "../domains/notifications/ports";
import { createSignupDomain } from "../domains/tenant-registry/signup";
import {
  createSignupPostgresStore,
  createSignupRateLimiter,
} from "../domains/tenant-registry/signup/adapters/postgres";
import { hashSecret } from "../domains/tenant-registry/signup/service";
import type { Database } from "../drizzle";
import { PLATFORM_HOST_SLUG } from "../platform/site-id";

/**
 * Where the signup page lives.
 *
 * The verification email must link to a **host that serves the signup layout**, and the client resolves its
 * layout from the host's slug — so the link goes to the platform host (`platform.<apex>`), which is the one
 * surface a customer without a tenant can reach. `SIGNUP_BASE_URL` overrides it, because an apex that does not
 * place the platform console one label deeper (a custom domain) cannot be derived by prefixing.
 */
export function signupBaseUrl(): string {
  const explicit = process.env.SIGNUP_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const appUrl = process.env.PUBLIC_APP_URL?.trim() || "http://localhost:5173";
  const url = new URL(appUrl);
  if (url.hostname.split(".")[0] === PLATFORM_HOST_SLUG) return `${url.origin}`;
  url.hostname = `${PLATFORM_HOST_SLUG}.${url.hostname}`;
  return url.origin;
}

/**
 * A tenant's own origin, for the "sign in once it is ready" link.
 *
 * Three spellings, most specific first: a template with `{slug}` (the real deployment shape), an existing
 * `STORE_PUBLIC_BASE_URL` that already carries a placeholder, and the development default the login and
 * password-reset links already use (`<slug>.localhost:<port>`). Returning something wrong would send a new
 * customer to a host that is not theirs, so the template is the supported way to say it in production.
 */
export function storeOrigin(slug: string): string {
  const template =
    process.env.STORE_ORIGIN_TEMPLATE?.trim() ||
    (process.env.STORE_PUBLIC_BASE_URL?.includes("{slug}")
      ? process.env.STORE_PUBLIC_BASE_URL.trim()
      : undefined);
  if (template) return template.replaceAll("{slug}", slug).replace(/\/$/, "");
  const port = process.env.CLIENT_DEV_PORT ?? "5173";
  return `http://${slug}.localhost:${port}`;
}

/**
 * Sends the signup mail through the **existing** comms transport.
 *
 * The platform org is the sender because a signup has no tenant yet, and `enqueueEmail` is the transactional
 * path (a verification link is not marketing: it needs no consent ledger and no unsubscribe header). Every
 * failure is reported as `delivered: false` and logged by the caller — a mail transport that is down must not
 * turn a recorded signup into a 500, and the response must not change either way.
 */
function createSignupMailer(
  notifications: NotificationsService | undefined,
  log: (event: string, details?: Record<string, unknown>) => void,
): {
  sendVerification(input: {
    to: string;
    slug: string;
    url: string;
  }): Promise<{ delivered: boolean }>;
  sendAlreadyRegistered(input: { to: string; loginUrl: string }): Promise<{ delivered: boolean }>;
} {
  const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
  const logLink = process.env.SIGNUP_VERIFICATION_LINK_LOG === "1";

  async function send(to: string, subject: string, html: string, text: string): Promise<boolean> {
    if (!notifications || !platformOrgId) {
      log("signup.mail_unconfigured", { hasTransport: Boolean(notifications) });
      return false;
    }
    const result = await notifications.enqueueEmail(platformOrgId, { to, subject, html, text });
    return result.skipped !== true;
  }

  return {
    async sendVerification({ to, url }) {
      // Development affordance, off by default: without SMTP the verification link has to be observable
      // somewhere, and logs are the only channel a local stack has. A production process must never print a
      // token — that is why this is an explicit flag and refuses to run in production.
      if (logLink && process.env.NODE_ENV !== "production") {
        log("signup.verification_link", { url });
      }
      const delivered = await send(
        to,
        "Verify your email to finish setting up your site",
        `<p>Confirm this address to finish setting up your site.</p><p><a href="${escapeHtml(url)}">Finish setting up</a></p><p>This link expires in 24 hours and can be used once.</p>`,
        `Confirm this address to finish setting up your site: ${url}\n\nThis link expires in 24 hours and can be used once.`,
      );
      return { delivered };
    },

    async sendAlreadyRegistered({ to, loginUrl }) {
      const delivered = await send(
        to,
        "You already have a site",
        `<p>This email already has a site. <a href="${escapeHtml(loginUrl)}">Sign in</a> to manage it.</p>`,
        `This email already has a site. Sign in to manage it: ${loginUrl}`,
      );
      return { delivered };
    },
  };
}

/** The link is built here, into HTML: a `&` in a query string must not become `&amp;`-equivalent breakage. */
function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Mounts the public signup surface: `POST /api/signup`, `…/verify`, `GET …/status`, `POST …/retry`, `GET …/slug`.
 *
 * Mounted without auth middleware on purpose — this is the tenant acquisition path, so anonymous is the point.
 * The provisioning pipeline is the **existing** one: the signup service drives the same `start`/`invite` the
 * platform operator route drives, so a signed-up tenant and an operator-created tenant are the same object
 * built by the same steps.
 */
export function mountSignupRoutes(
  app: Hono,
  options: {
    db: Database;
    provisioning: {
      start(input: {
        slug: string;
        idempotencyKey: string;
        requestedBy: string;
      }): Promise<{ record: { orgId: string }; created: boolean }>;
      invite(orgId: string, email: string): Promise<unknown>;
      get(orgId: string): Promise<{
        state: "pending" | "in_progress" | "ready" | "failed";
        steps: Record<string, { status: "pending" | "done" | "failed" | "unknown" } | undefined>;
      } | null>;
    };
    /** The comms transport the signup mail rides; absent means "record it, deliver nothing". */
    notifications?: NotificationsService;
    /** The tenant directory, the authority for slugs that were never signed up through this flow. */
    findBySlug(slug: string): Promise<unknown | null>;
  },
): ReturnType<typeof createSignupDomain> {
  const log = (event: string, details?: Record<string, unknown>) => {
    console.info(`[signup] ${event}`, details ?? {});
  };

  const domain = createSignupDomain({
    store: createSignupPostgresStore(options.db),
    limiter: createSignupRateLimiter(options.db),
    mail: createSignupMailer(options.notifications, log),
    provisioning: {
      // The adapter three methods wide: signup names what it needs from the pipeline, so it cannot start using
      // `offboard` or `backfill` by accident and the reuse stays visible in one place.
      async start(input) {
        const { record } = await options.provisioning.start(input);
        return { orgId: record.orgId, created: true };
      },
      invite: (orgId, email) => options.provisioning.invite(orgId, email).then(() => undefined),
      get: async (orgId) => {
        const record = await options.provisioning.get(orgId);
        if (!record) return null;
        return { state: record.state, steps: record.steps };
      },
    },
    urls: {
      verifyUrl: (token) => `${signupBaseUrl()}/signup?token=${encodeURIComponent(token)}`,
      loginUrl: (slug) => `${storeOrigin(slug)}/login`,
    },
    slugTakenByTenant: async (slug) => (await options.findBySlug(slug)) !== null,
    // Hashing here and in the limiter: the domain never sees a raw IP or token in its stored rows.
    hash: hashSecret,
    log,
  });

  app.route("/api/signup", domain.routes);
  return domain;
}
