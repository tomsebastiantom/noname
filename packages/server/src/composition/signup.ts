import type { Hono } from "hono";
import type { SetPasswordLinks } from "../domains/auth/set-password-link";
import { SET_PASSWORD_INVITE_REDIRECT } from "../domains/auth/set-password-policy";
import type { NotificationsService } from "../domains/notifications/ports";
import type { ProvisioningRecord } from "../domains/tenant-registry/provisioning/ports";
import { invitedUserId } from "../domains/tenant-registry/provisioning/ports";
import type { SignupOwnerLinkPort, SignupOwnerMailPort } from "../domains/tenant-registry/signup";
import { createSignupDomain } from "../domains/tenant-registry/signup";
import {
  createSignupPostgresStore,
  createSignupRateLimiter,
} from "../domains/tenant-registry/signup/adapters/postgres";
import { hashSecret, SIGNUP_LIMITS } from "../domains/tenant-registry/signup/service";
import type { Database } from "../drizzle";
import { ServiceUnavailableError } from "../kernel/errors/domain-error";
import { PLATFORM_HOST_SLUG } from "../platform/site-id";

/** The deployment's public facts, which a domain must not read from the environment itself. */
export type SignupDeployment = {
  /** Where the signup page lives (the link in the verification email points at it). */
  signupBaseUrl: string;
  /** A tenant's own origin, for the "sign in once it's ready" link. `{slug}` is substituted. */
  storeOriginTemplate: string;
};

/**
 * Where the signup page lives.
 *
 * The verification email must link to a **host that serves the signup layout**, and the client resolves its layout
 * from the host's slug — so the link goes to the platform host (`platform.<apex>`), the one surface a customer
 * without a tenant can reach. `SIGNUP_BASE_URL` overrides it, because an apex that does not place the platform
 * console one label deeper (a custom domain) cannot be derived by prefixing.
 *
 * **Fails closed in production.** A derived `localhost` URL in a production process would mail every new customer a
 * link to their own aggregate; the boot assertion in `mountSignupRoutes` turns that into a startup failure with the
 * variable named, instead of a silent 202 that cannot work.
 */
export function signupBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SIGNUP_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const appUrl = env.PUBLIC_APP_URL?.trim();
  if (!appUrl) {
    if (env.NODE_ENV === "production") {
      throw new ServiceUnavailableError(
        "PUBLIC_APP_URL or SIGNUP_BASE_URL is required in production: the verification link has no host",
      );
    }
    return "http://platform.localhost:5173";
  }
  const url = new URL(appUrl);
  if (url.hostname.split(".")[0] === PLATFORM_HOST_SLUG) return url.origin;
  url.hostname = `${PLATFORM_HOST_SLUG}.${url.hostname}`;
  return url.origin;
}

/**
 * A tenant's own origin, for the "sign in once it is ready" link.
 *
 * Three spellings, most specific first: a template with `{slug}` (the real deployment shape), an existing
 * `STORE_PUBLIC_BASE_URL` that already carries a placeholder, and the development default the login and
 * password-reset links already use (`<slug>.localhost:<port>`). In production an unconfigured template is a boot
 * failure rather than a URL that sends a new customer to a localhost host.
 */
export function storeOriginTemplate(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.STORE_ORIGIN_TEMPLATE?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const base = env.STORE_PUBLIC_BASE_URL?.trim();
  if (base?.includes("{slug}")) return base.replace(/\/$/, "");
  if (env.NODE_ENV === "production") {
    throw new ServiceUnavailableError(
      "STORE_ORIGIN_TEMPLATE (containing {slug}) is required in production: the login link has no tenant host",
    );
  }
  return `http://{slug}.localhost:${env.CLIENT_DEV_PORT ?? "5173"}`;
}

/**
 * Sends the signup mail through the **existing** comms transport.
 *
 * The platform org is the sender because a signup has no tenant yet, and `enqueueEmail` is the transactional path
 * (a verification link is not marketing: it needs no consent ledger and no unsubscribe header). Every failure is
 * reported as `queued: false` and logged by the caller — a mail transport that cannot enqueue must not turn a
 * recorded signup into a 500, and the response must not change either way. `queued: true` means the transport
 * accepted the message for delivery; the relay can still fail afterwards (e.g. no comms credentials for the
 * sender org in dev), so this is not a delivery receipt.
 */
export type PlatformMailer = {
  configured: boolean;
  sendVerification(input: { to: string; slug: string; url: string }): Promise<{ queued: boolean }>;
  sendAlreadyRegistered(input: { to: string; loginUrl: string }): Promise<{ queued: boolean }>;
};

/**
 * The tenant's sign-in URL for its first admin: after login, land on the admin dashboard rather than
 * the storefront. `LoginForm` reads `?redirect=` (safe same-origin paths) and navigates there.
 */
export function tenantAdminLoginUrl(originTemplate: string, slug: string): string {
  return `${originTemplate.replaceAll("{slug}", slug)}/login?redirect=%2Fadmin`;
}

/**
 * Binds the shared auth set-password mechanism to the signup owner's narrow ports (RFC §6.3).
 *
 * The `/admin` redirect and the platform-org sender are flow policy, so composition owns them here; the signup
 * domain only knows "issue a link for this owner" and "mail this link", and never learns the admin path.
 */
export function signupOwnerSetPasswordPorts(links: SetPasswordLinks): {
  ownerLink: SignupOwnerLinkPort;
  ownerMail: SignupOwnerMailPort;
} {
  return {
    ownerLink: {
      issue: (input) => links.issuer.issue({ ...input, redirect: SET_PASSWORD_INVITE_REDIRECT }),
    },
    ownerMail: {
      send: (input) => links.mail.send({ flow: "signup_owner", ...input }),
    },
  };
}

export function createSignupMailer(
  notifications: NotificationsService | undefined,
  log: (event: string, details?: Record<string, unknown>) => void,
): PlatformMailer {
  const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
  const logLink = process.env.SIGNUP_VERIFICATION_LINK_LOG === "1";
  const configured = Boolean(notifications && platformOrgId);

  async function send(to: string, subject: string, html: string, text: string): Promise<boolean> {
    if (!notifications || !platformOrgId) {
      log("signup.mail_unconfigured", { hasTransport: Boolean(notifications) });
      return false;
    }
    const result = await notifications.enqueueEmail(platformOrgId, { to, subject, html, text });
    return result.skipped !== true;
  }

  return {
    configured,
    async sendVerification({ to, url }) {
      // Development affordance, off by default: without SMTP the verification link has to be observable somewhere,
      // and logs are the only channel a local stack has. A production process must never print a token — that is why
      // this is an explicit flag and refuses to run in production.
      if (logLink && process.env.NODE_ENV !== "production") {
        log("signup.verification_link", { url });
      }
      const queued = await send(
        to,
        "Verify your email to finish setting up your site",
        `<p>Confirm this address to finish setting up your site.</p><p><a href="${escapeHtml(url)}">Finish setting up</a></p><p>This link expires in 24 hours and can be used once.</p>`,
        `Confirm this address to finish setting up your site: ${url}\n\nThis link expires in 24 hours and can be used once.`,
      );
      return { queued };
    },

    async sendAlreadyRegistered({ to, loginUrl }) {
      const queued = await send(
        to,
        "You already have a site",
        `<p>This email already has a site. <a href="${escapeHtml(loginUrl)}">Sign in</a> to manage it.</p>`,
        `This email already has a site. Sign in to manage it: ${loginUrl}`,
      );
      return { queued };
    },
  };
}

/** The link is built into HTML: a `&` in a query string must not become broken markup. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Mounts the public signup surface: `POST /api/signup`, `…/verify`, `GET …/status`, `POST …/retry`, `GET …/slug`.
 *
 * Mounted without auth middleware on purpose — this is the tenant acquisition path, so anonymous is the point. The
 * provisioning pipeline is the **existing** one: the signup service drives the same `start`/`invite` the platform
 * operator route drives, so a signed-up tenant and an operator-created tenant are the same object built by the
 * same steps.
 *
 * Two composition facts are reported rather than assumed, because both fail silently otherwise:
 *
 *  - the **mailer** may be unconfigured (`notifications` absent, or `PLATFORM_ORG_ID` unset). Signups are still
 *    recorded — a dev stack relies on that — but nobody can finish one, so the mount logs a warning once at boot;
 *  - the **deployment URLs and the hash pepper** are resolved at boot in production by `signupBaseUrl`,
 *    `storeOriginTemplate` and the pepper check, which throw rather than fall back to localhost or to an unsalted
 *    hash.
 */
export function mountSignupSurface(
  app: Hono,
  options: {
    db: Database;
    provisioning: {
      start(input: {
        slug: string;
        defaultLocale: string;
        idempotencyKey: string;
        requestedBy: string;
      }): Promise<{ record: { orgId: string }; created: boolean }>;
      /** Returns the record so the owner adapter can read `steps.invite.detail.userId` (RFC D6). */
      invite(orgId: string, email: string): Promise<Pick<ProvisioningRecord, "steps">>;
      get(orgId: string): Promise<{
        state: "pending" | "in_progress" | "ready" | "failed";
        steps: Record<string, { status: "pending" | "done" | "failed" | "unknown" } | undefined>;
        updatedAt: Date;
        attempts: number;
      } | null>;
      /** Re-runs the recorded steps; the queue adapter's job, injected so a test can run them inline. */
      run(orgId: string): Promise<unknown>;
    };
    /** Queue handoff for a resumed run: the same `enqueueProvisioning` the operator route uses. */
    enqueue?: (orgId: string) => Promise<void>;
    /** The comms transport the signup mail rides; absent means "record it, deliver nothing". */
    notifications?: NotificationsService;
    /** The shared auth set-password issuer + branded mail (RFC D5/D6); owner link uses the `/admin` redirect. */
    setPasswordLinks: SetPasswordLinks;
    /** The tenant directory, the authority for slugs that were never signed up through this flow. */
    findBySlug(slug: string): Promise<unknown | null>;
  },
): ReturnType<typeof createSignupDomain> {
  const log = (event: string, details?: Record<string, unknown>) => {
    console.info(`[signup] ${event}`, details ?? {});
  };

  const base = signupBaseUrl();
  const originTemplate = storeOriginTemplate();
  const mailer = createSignupMailer(options.notifications, log);
  if (!mailer.configured) {
    // Loud, once, at boot: the truth is "signups will be recorded and no mail will arrive". This warning is the
    // signal — the mount does not return a flag, because a value nobody consumes is a claim, not a control.
    console.warn(
      "[signup] mail transport unconfigured (no comms transport or PLATFORM_ORG_ID): signups are recorded but no verification mail is sent",
    );
  }

  // Hashed with a deployment secret, so a rate-limit key or a token hash cannot be reversed by enumerating IPv4
  // space or guessing at random tokens. Fail closed in production, like the URLs above: an unsalted hash of an
  // address is reversible, and a limiter that leaks who signed up is worse than one that refuses to boot.
  const pepper = process.env.SIGNUP_HASH_PEPPER?.trim() ?? "";
  if (!pepper) {
    if (process.env.NODE_ENV === "production") {
      throw new ServiceUnavailableError(
        "SIGNUP_HASH_PEPPER is required in production: rate-limit keys and token hashes are otherwise reversible",
      );
    }
    console.warn("[signup] SIGNUP_HASH_PEPPER unset: hashes are unsalted (development only)");
  }
  const hash = (value: string) => hashSecret(`${pepper}:${value}`);

  const ownerPorts = signupOwnerSetPasswordPorts(options.setPasswordLinks);
  const domain = createSignupDomain({
    store: createSignupPostgresStore(options.db, {
      abandonedRetentionDays: Math.round(SIGNUP_LIMITS.abandonedRetentionMs / 86_400_000),
      statusTokenTtlDays: Math.round(SIGNUP_LIMITS.statusTokenTtlMs / 86_400_000),
    }),
    limiter: createSignupRateLimiter(options.db),
    mail: mailer,
    ...ownerPorts,
    provisioning: {
      // The adapter is four methods wide: signup names what it needs from the pipeline, so it cannot start using
      // `offboard` or `backfill` by accident and the reuse stays visible in one place.
      async start(input) {
        const { record } = await options.provisioning.start(input);
        return { orgId: record.orgId, created: true };
      },
      /**
       * `start` is an idempotent create and does nothing for a record that is not `pending`, so a failed run stays
       * failed unless something resumes it. The queue when there is one (it survives the request and retries),
       * inline otherwise (tests and one-off scripts).
       */
      async resume(orgId) {
        if (options.enqueue) {
          await options.enqueue(orgId);
          return;
        }
        await options.provisioning.run(orgId);
      },
      invite: async (orgId, email) => {
        const record = await options.provisioning.invite(orgId, email);
        return { userId: invitedUserId(record) ?? null };
      },
      get: async (orgId) => {
        const record = await options.provisioning.get(orgId);
        if (!record) return null;
        return {
          state: record.state,
          steps: record.steps,
          // Staleness needs a timestamp: `in_progress` alone cannot tell "running" from "the worker died".
          updatedAt: record.updatedAt.toISOString(),
          attempts: record.attempts,
        };
      },
    },
    urls: {
      verifyUrl: (token) => `${base}/signup?token=${encodeURIComponent(token)}`,
      // First admin signs in and lands on the dashboard, not the storefront.
      loginUrl: (slug) => tenantAdminLoginUrl(originTemplate, slug),
    },
    slugTakenByTenant: async (slug) => (await options.findBySlug(slug)) !== null,
    // Hashed here and in the limiter: the domain never sees a raw address or token in its stored rows.
    hash,
    log,
  });

  app.route("/api/signup", domain.routes);
  return domain;
}
