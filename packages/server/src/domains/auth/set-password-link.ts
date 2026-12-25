import {
  inviteSetPasswordLinkUrl,
  passwordResetLinkUrl,
  requestPasswordResetCode,
  setPasswordLinkUrl,
} from "./adapters/zitadel/users";
import { SET_PASSWORD_INVITE_REDIRECT } from "./set-password-policy";

/**
 * The auth-owned set-password link mechanism (RFC D5/D6): one place that asks ZITADEL for a one-time
 * password-reset `returnCode` and builds the existing `/login` reset URL. Every flow — platform onboarding,
 * signup owner, Team invite and Forgot password — calls this same issuer, so the URL shape, the invite redirect
 * and the dev-only link log cannot drift per caller. The code is never persisted; requesting a new code
 * invalidates the previous one (ZITADEL owns expiry and single-use validation).
 */
export interface SetPasswordLinkIssuer {
  /**
   * Request a fresh code and build the link. `redirect` is a same-origin path the reset view returns to after
   * setting the password; invite flows pass `SET_PASSWORD_INVITE_REDIRECT` (`/admin`), Forgot password omits it.
   */
  issue(input: {
    orgId: string;
    userId: string;
    slug: string;
    redirect?: string | null;
  }): Promise<{ url: string }>;
}

/**
 * Which flow is sending the link. It decides the sender org (RFC §3 item 6/D8): platform onboarding and signup
 * owner mail from the platform org, Team invite and Forgot password mail from the tenant org.
 */
export type SetPasswordMailFlow =
  | "first_admin_invite"
  | "signup_owner"
  | "team_invite"
  | "password_reset";

/**
 * The branded Noname mail seam. `send` enqueues through `notifications.enqueueEmail`; `queued` is transport
 * enqueue acceptance only, never a delivery receipt. A missing transport/platform sender or an enqueue failure
 * is reported as `queued:false` and logged — the port never throws, so an account/role write already performed
 * can never be rolled back or hidden by a mail failure.
 */
export interface SetPasswordMailPort {
  send(input: {
    flow: SetPasswordMailFlow;
    /** Tenant org of the person being emailed; the sender org is resolved from `flow` by composition. */
    orgId: string;
    to: string;
    slug: string;
    url: string;
    userId?: string;
  }): Promise<{ queued: boolean }>;
}

/** The two halves composition wires into auth, provisioning and signup. */
export type SetPasswordLinks = {
  issuer: SetPasswordLinkIssuer;
  mail: SetPasswordMailPort;
};

/**
 * Dev-only link logging (D13). Never true in production, even when the flag is set: the URL carries a live
 * one-time code, and production must get the link from the email body, never from logs.
 */
export function setPasswordLinkLogEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTH_SET_PASSWORD_LINK_LOG === "1" && env.NODE_ENV !== "production";
}

/**
 * The one issuer implementation. `originTemplate` is the deployment's tenant-origin template (`{slug}`), resolved
 * at boot by the composition root (the same `storeOriginTemplate` signup uses, so there is one URL source).
 */
export function createSetPasswordLinkIssuer(deps: {
  originTemplate: string;
  log?: (event: string, details?: Record<string, unknown>) => void;
  env?: NodeJS.ProcessEnv;
}): SetPasswordLinkIssuer {
  const log = deps.log ?? ((event, details) => console.info(`[auth] ${event}`, details ?? {}));
  const logLink = setPasswordLinkLogEnabled(deps.env ?? process.env);
  return {
    async issue({ orgId, userId, slug, redirect }) {
      const code = await requestPasswordResetCode(orgId, userId);
      const origin = deps.originTemplate.replaceAll("{slug}", slug);
      const base = { origin, userId, code, orgId };
      const url =
        redirect === SET_PASSWORD_INVITE_REDIRECT
          ? inviteSetPasswordLinkUrl(base)
          : redirect
            ? setPasswordLinkUrl({ ...base, redirect })
            : passwordResetLinkUrl(base);
      if (logLink) {
        log("set_password_link", { slug, purpose: redirect ? "invite" : "reset", url });
      }
      return { url };
    },
  };
}
