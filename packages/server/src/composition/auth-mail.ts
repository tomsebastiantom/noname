import {
  createSetPasswordLinkIssuer,
  type SetPasswordLinks,
  type SetPasswordMailFlow,
  type SetPasswordMailPort,
} from "../domains/auth/set-password-link";
import type { NotificationsService } from "../domains/notifications/ports";
import { escapeHtml, storeOriginTemplate } from "./signup";

/**
 * The branded Noname set-password/reset mail and the shared `SetPasswordLinkIssuer` (RFC D5–D8/D13).
 *
 * One composer and one sender seam for all four flows. The sender org is a property of the flow, not of the
 * call site: platform onboarding and the signup owner mail from the platform org, while Team invite and
 * Forgot password mail from the tenant org — the boundary each flow already had. `enqueueEmail` is the
 * transactional path (a set-password link is not marketing: no consent ledger, no unsubscribe header), and
 * `queued` means the transport accepted the message for delivery, never that it was delivered.
 *
 * `originTemplate` is the deployment's tenant-origin template (`{slug}`); bootstrap resolves it through
 * `storeOriginTemplate()` once, so auth links and signup links share one URL source and fail closed at boot.
 */
export type SetPasswordEmail = {
  subject: string;
  html: string;
  text: string;
};

/** ZITADEL's default password-reset code expiry (RFC §9.2; changing it is a non-goal). The copy states it. */
const LINK_EXPIRY_COPY = "1 hour";

/**
 * Composes the branded email body for one link.
 *
 * Both kinds state the link's purpose, that it is one-time, and its expiry, and both carry the Forgot-password
 * fallback (the ready screen and login page already offer it; the invitee is ACTIVE so it works). The link
 * itself is the only credential: no password or code is ever repeated outside the URL.
 */
export function composeSetPasswordEmail(input: {
  kind: "invite" | "reset";
  storeName: string;
  url: string;
}): SetPasswordEmail {
  const store = escapeHtml(input.storeName);
  const link = escapeHtml(input.url);
  const plainStore = input.storeName;
  if (input.kind === "reset") {
    return {
      subject: `Reset your password for ${plainStore}`,
      html:
        `<p>We received a request to reset the password for your account on <strong>${store}</strong>.</p>` +
        `<p><a href="${link}">Choose a new password</a>. If you did not request this, you can ignore this email; your password will not change.</p>` +
        `<p>This link can be used once and expires in ${LINK_EXPIRY_COPY}. If it has expired, request a new one from the sign-in page.</p>`,
      text:
        `We received a request to reset the password for your account on ${plainStore}.\n\n` +
        `Choose a new password: ${input.url}\n\n` +
        `This link can be used once and expires in ${LINK_EXPIRY_COPY}. If it has expired, request a new one from the sign-in page.\n\n` +
        "If you did not request this, you can ignore this email; your password will not change.",
    };
  }
  return {
    subject: `Set your password for ${plainStore}`,
    html:
      `<p>An account has been created for you on <strong>${store}</strong>.</p>` +
      `<p><a href="${link}">Set your password</a> to sign in and manage ${store}.</p>` +
      `<p>This link can be used once and expires in ${LINK_EXPIRY_COPY}. If it has expired, use “Forgot password” on the sign-in page or ask for a new invite.</p>`,
    text:
      `An account has been created for you on ${plainStore}.\n\n` +
      `Set your password: ${input.url}\n\n` +
      `This link can be used once and expires in ${LINK_EXPIRY_COPY}. If it has expired, use "Forgot password" on the sign-in page or ask for a new invite.`,
  };
}

const PLATFORM_SENDER_FLOWS: ReadonlySet<SetPasswordMailFlow> = new Set([
  "first_admin_invite",
  "signup_owner",
]);

export function createAuthMailComposition(deps: {
  notifications?: Pick<NotificationsService, "enqueueEmail">;
  platformOrgId?: string;
  originTemplate: string;
  log?: (event: string, details?: Record<string, unknown>) => void;
  env?: NodeJS.ProcessEnv;
}): SetPasswordLinks {
  const log = deps.log ?? ((event, details) => console.info(`[auth-mail] ${event}`, details ?? {}));
  const env = deps.env ?? process.env;
  const platformOrgId = deps.platformOrgId?.trim() || undefined;
  if (env.AUTH_SET_PASSWORD_LINK_LOG === "1" && env.NODE_ENV === "production") {
    // Refused, not honoured: the code/URL is a live credential and production never logs it.
    log("set_password_link_log_refused", { reason: "NODE_ENV=production" });
  }
  const issuer = createSetPasswordLinkIssuer({ originTemplate: deps.originTemplate, log, env });

  const mail: SetPasswordMailPort = {
    async send(input) {
      const senderOrgId = PLATFORM_SENDER_FLOWS.has(input.flow) ? platformOrgId : input.orgId;
      if (!deps.notifications || !senderOrgId) {
        // Same boundary the signup mailer already had: recorded, not thrown, and `queued:false` says no
        // transport accepted the message.
        log("set_password_mail_unconfigured", {
          flow: input.flow,
          hasTransport: Boolean(deps.notifications),
          hasPlatformOrg: Boolean(platformOrgId),
        });
        return { queued: false };
      }
      const message = composeSetPasswordEmail({
        kind: input.flow === "password_reset" ? "reset" : "invite",
        storeName: input.slug,
        url: input.url,
      });
      try {
        const result = await deps.notifications.enqueueEmail(senderOrgId, {
          to: input.to,
          ...message,
          ...(input.userId ? { userId: input.userId } : {}),
        });
        // Transport acceptance only: the relay can still fail (e.g. no comms credentials for the sender org).
        const queued = result.skipped !== true;
        log("set_password_mail", { flow: input.flow, queued });
        return { queued };
      } catch (cause) {
        log("set_password_mail_failed", {
          flow: input.flow,
          error: cause instanceof Error ? cause.name : "unknown",
        });
        return { queued: false };
      }
    },
  };

  return { issuer, mail };
}

/**
 * The boot-time construction of the shared mechanism: resolves the tenant-origin template through
 * `storeOriginTemplate()` (one URL source with signup; fail-closed in production) and logs under `[auth-mail]`.
 * A named factory so `bootstrap.ts` pays one wiring line instead of growing its line ratchet.
 */
export function createBootAuthMail(
  notifications: Pick<NotificationsService, "enqueueEmail"> | undefined,
  platformOrgId: string | undefined = process.env.PLATFORM_ORG_ID?.trim(),
): SetPasswordLinks {
  return createAuthMailComposition({
    ...(notifications ? { notifications } : {}),
    ...(platformOrgId ? { platformOrgId } : {}),
    originTemplate: storeOriginTemplate(),
    log: (event, details) => console.info(`[auth-mail] ${event}`, details ?? {}),
  });
}
