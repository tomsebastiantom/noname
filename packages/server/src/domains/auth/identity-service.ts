import type { InviteWarning } from "@noname/contracts";
import { WELCOME_NOTIFICATION_TEMPLATE_KEY } from "@noname/notification-defaults";
import {
  teamRoleAssignments,
  upsertUserProjectRoles,
  upsertUserTeamRole,
} from "../../kernel/auth/zitadel/authorizations";
import { upsertZitadelIdp } from "../../kernel/auth/zitadel/management";
import { findZitadelUserById } from "../../kernel/auth/zitadel/users";
import type {
  AssetDocumentService,
  ContentDocumentService,
  MediaRef,
  TenantSettingsService,
} from "../../kernel/documents/ports";
import type { TenantSettingsExecutor } from "../../kernel/documents/ports/tenant-settings-store";
import {
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import type { CursorCodec } from "../../kernel/http/pagination";
import { prepareAvatarImage } from "../../kernel/media/avatar-image";
import { zitadelProjectId } from "../../kernel/runtime/zitadel-project-id";
import { mapWithConcurrency } from "../../platform/concurrency";
import { noteSwallowed } from "../../platform/swallowed";
import {
  idpIdForProvider,
  isBuiltinLoginProvider,
  listPublishedAuthProviders,
  mergeAuthConfig,
  normalizeAuthConfig,
  resolveLoginProviders,
} from "../documents/contracts";
import type { CommsContactStorage } from "../notifications/contacts";
import { isMissingNotificationTemplateError } from "../notifications/errors";
import type { NotificationsService } from "../notifications/ports";
import {
  buildOAuthAuthorizeUrl,
  completeLoginWithTotp,
  exchangeAuthorizationCode,
  loginWithCredentials,
} from "./adapters/zitadel/client";
import {
  startTotpRegistration,
  userHasTotpFactor,
  verifyTotpRegistration,
} from "./adapters/zitadel/mfa";
import {
  clearUserAvatar,
  deactivateUser as deactivateZitadelUser,
  findUserIdByEmail,
  inviteHumanUser,
  listOrgUsers,
  reactivateUser as reactivateZitadelUser,
  registerHumanUser,
  removeTotpFactor,
  setPasswordWithVerificationCode,
  unlockUser as unlockZitadelUser,
  updateUserDisplayName,
  writeUserAvatar,
} from "./adapters/zitadel/users";
import { resolveProviderIconUrls } from "./asset-url";
import { assertPasswordResetEnabled } from "./auth-flow-guards";
import { avatarObjectKey } from "./avatar-key";
import {
  credentialsFromPatch,
  IDP_PROVIDER_IDS,
  IDP_PROVIDER_REGISTRY,
  type IdpProviderId,
  publicProviderLabels,
  resolveIdpUpdate,
} from "./idp-registry";
import {
  AUTH_TEAM_USERS_CURSOR_KIND,
  authCursorCodec,
  authTeamUsersFingerprint,
  normalizeAuthListSearch,
  pageSortedRows,
} from "./pagination";
import type {
  AdminPasswordResetInput,
  AuthConfig,
  AvatarPointerStore,
  AvatarRef,
  AvatarStorage,
  IdentityService,
  TeamUser,
} from "./ports";
import type { SetPasswordLinks } from "./set-password-link";
import { SET_PASSWORD_INVITE_REDIRECT } from "./set-password-policy";

/**
 * The identity service: ZITADEL people, sessions, MFA, password flows, the login configuration and IdP login.
 *
 * Nothing here answers "what may this person do" — that is the authorization service (`authorization-service.ts`).
 * The one place the two meet is `/session`, where the route asks this service for the identity facts and the
 * authorization service for the projection, and returns them as one JSON body (SRV-ID-05).
 *
 * Avatars (L60/H1) are identity: the pointer is a local indexed projection, the bytes are a private object addressed by an
 * auth-owned `AvatarStorage` port. The service owns the pointer/bytes transaction so a caller cannot set one without the
 * other; ZITADEL metadata is a best-effort write-through for portability, never the delivery-path authority.
 */
export function createIdentityService(
  deps: {
    tenantSettings: TenantSettingsService;
    assets: AssetDocumentService;
    content: Pick<ContentDocumentService, "findByType">;
    /** The authoritative avatar pointer projection (H1). */
    avatarPointers: AvatarPointerStore;
    /** The private avatar bucket, from the composition root (typed 503 when R2 is not configured). */
    avatarStorage: AvatarStorage;
    notifications?: Pick<NotificationsService, "notify">;
    /**
     * The RFC D5 set-password mechanism: a ZITADEL `returnCode` link plus the branded Noname mail. Composition
     * always supplies it (`createAuthDomain` requires it); optional only so structural fakes of unrelated
     * identity methods stay valid. A password flow that needs it logs "not configured" rather than silently
     * inviting without a credential or leaking existence through an error.
     */
    setPasswordLinks?: SetPasswordLinks;
    /**
     * Write-through (RFC-COMMS-001 §4.1): creating a ZITADEL user also creates the comms contact.
     * The contact row is a projection for sending; it must not wait for the first message.
     */
    contacts?: Pick<CommsContactStorage, "upsertContact">;
  },
  options: { cursorCodec?: CursorCodec } = {},
): IdentityService {
  const {
    tenantSettings,
    assets,
    content,
    notifications,
    contacts,
    avatarPointers,
    avatarStorage,
    setPasswordLinks,
  } = deps;

  async function ensureContact(
    orgId: string,
    input: { userId: string; email: string; givenName?: string; familyName?: string },
    source: string,
  ): Promise<void> {
    if (!contacts) return;
    const displayName = [input.givenName, input.familyName]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(" ");
    try {
      await contacts.upsertContact({
        orgId,
        userId: input.userId,
        email: input.email.trim().toLowerCase(),
        displayName: displayName || null,
        source,
      });
    } catch (err) {
      // A contact is a projection: failing to write it must not fail account creation, and the
      // send path would create it on first send anyway.
      console.warn(`[auth.${source}] contact write-through failed:`, err);
    }
  }

  async function loadAuth(orgId: string) {
    const settings = await tenantSettings.get(orgId);
    return normalizeAuthConfig(settings.auth);
  }

  /**
   * Shared password-reset prelude: the auth-config gate, the tenant slug (reset links need a host) and the
   * org-scoped email → id lookup. Public Forgot treats "no user in this org" as constant success; the
   * authenticated admin route treats it as a typed NotFound (the target vanished between roster read and lookup).
   */
  async function passwordResetTarget(input: { orgId: string; email: string }): Promise<{
    slug: string;
    userId: string | null;
  }> {
    const { slug } = await passwordResetSettings(input.orgId);
    const userId = await findUserIdByEmail(input.orgId, input.email);
    return { slug, userId };
  }

  /**
   * The settings half of password reset: auth-config gate and store slug. The admin route calls this before taking
   * the org lock, so the lock no longer holds a database connection while the tenant settings service reads.
   */
  async function passwordResetSettings(orgId: string): Promise<{ slug: string }> {
    const auth = await loadAuth(orgId);
    assertPasswordResetEnabled(auth);
    const settings = await tenantSettings.get(orgId);
    const slug = settings.slug?.trim();
    if (!slug) {
      throw new ValidationError("slug", "Store slug is required for password reset emails");
    }
    return { slug };
  }

  /**
   * Issue a fresh ZITADEL reset code and enqueue the branded tenant-org reset mail (no `/admin` redirect).
   * `queued` is transport acceptance only. Code-request failures propagate as the typed ZITADEL error; a mail
   * throw is wrapped as a typed `ServiceUnavailableError` with safe details (org id + error name only).
   */
  async function sendPasswordResetEmail(input: {
    orgId: string;
    userId: string;
    slug: string;
    email: string;
  }): Promise<{ queued: boolean }> {
    if (!setPasswordLinks) {
      throw new ServiceUnavailableError("Set-password delivery is not configured");
    }
    const { url } = await setPasswordLinks.issuer.issue({
      orgId: input.orgId,
      userId: input.userId,
      slug: input.slug,
    });
    try {
      return await setPasswordLinks.mail.send({
        flow: "password_reset",
        orgId: input.orgId,
        to: input.email,
        slug: input.slug,
        url,
        userId: input.userId,
      });
    } catch (cause) {
      throw new ServiceUnavailableError("Password reset email could not be queued", {
        orgId: input.orgId,
        reason: cause instanceof Error ? cause.name : "unknown",
      });
    }
  }

  async function loadTeamUsers(orgId: string): Promise<TeamUser[]> {
    const projectId = zitadelProjectId();
    const roleMap = await teamRoleAssignments(orgId, projectId);
    const users = await listOrgUsers(orgId);
    const teamUsers = users.filter((user) => roleMap.has(user.userId));

    // One Zitadel call per user for the MFA column — Zitadel's search API has no
    // "authentication factors for N users" batch endpoint, so this fans out with bounded
    // concurrency rather than either a `for` loop (O(n) sequential latency) or an unbounded
    // `Promise.all` (risks tripping Zitadel's per-org rate limit on large teams).
    const mfaEnrolledByUserId = await mapWithConcurrency(
      teamUsers,
      10,
      async (user) => [user.userId, await userHasTotpFactor(orgId, user.userId)] as const,
    );
    const mfaMap = new Map(mfaEnrolledByUserId);

    return teamUsers.map((user) => ({
      userId: user.userId,
      email: user.email,
      displayName: user.displayName,
      state: user.state,
      role: roleMap.get(user.userId) ?? "editor",
      // Absent means the adapter could not answer; keep that distinct from "no factor".
      mfaEnrolled: mfaMap.get(user.userId) ?? null,
    }));
  }

  async function publicConfig(orgId: string): Promise<AuthConfig> {
    const auth = await loadAuth(orgId);
    const publishedProviders = await listPublishedAuthProviders(content, orgId);
    const providers = resolveLoginProviders(auth, publishedProviders);
    const allowPassword = auth.allowPassword;

    const providerLabels: Record<string, string> = { ...(auth.providerLabels ?? {}) };
    const providerIconAssets: Record<string, MediaRef> = { ...(auth.providerIconAssets ?? {}) };
    for (const provider of publishedProviders) {
      if (!providers.includes(provider.providerId)) continue;
      providerLabels[provider.providerId] = provider.name;
      if (provider.iconDocumentId) {
        providerIconAssets[provider.providerId] = { documentId: provider.iconDocumentId };
      }
    }

    return {
      providers,
      allowPassword,
      allowSignUp: auth.allowSignUp === true,
      allowPasswordReset: allowPassword && auth.allowPasswordReset !== false,
      requireMfaForAdmin: auth.requireMfaForAdmin === true,
      // The tenant avatar policy (D11) is part of the auth surface: the admin settings panel edits it and the avatar
      // route enforces it. Exposing it on the public login config is harmless — it names who may read avatars, not a
      // secret — and it is the same read the settings panel already performs.
      avatarVisibility: auth.avatarVisibility,
      providerLabels: publicProviderLabels(providers, providerLabels),
      providerIcons: await resolveProviderIconUrls(orgId, providers, providerIconAssets, assets),
    };
  }

  /**
   * The tenant's avatar exposure policy, read past the settings cache.
   *
   * `TenantSettingsService.get()` is cached for the storefront hot path; a tenant admin who switches back to `team`
   * expects the next anonymous read to be refused, not up to 30 s later (D12: switching to team takes effect
   * immediately for uncached requests). `getFresh` is optional only so structural fakes stay valid.
   */
  async function avatarVisibilityFor(orgId: string) {
    const settings = await (tenantSettings.getFresh
      ? tenantSettings.getFresh(orgId)
      : tenantSettings.get(orgId));
    return normalizeAuthConfig(settings.auth).avatarVisibility;
  }

  /**
   * Whether a stored pointer still names this org/user/version.
   *
   * A row is writable by an operator or a migration, so it is never trusted as a path: a mismatched key would delete
   * or read another person's object, and a malformed version (`bad/version`) makes `avatarObjectKey` throw a 400-shaped
   * validation error. The check returns a decision instead of throwing; the caller records **one** event with the
   * matching reason (mismatch vs malformed version), then answers 404 (read) or skips the delete (write).
   */
  type PointerKeyCheck = { kind: "ok"; key: string } | { kind: "mismatch" } | { kind: "malformed" };

  function checkPointerKey(orgId: string, userId: string, pointer: AvatarRef): PointerKeyCheck {
    try {
      const expected = avatarObjectKey(orgId, userId, pointer.version);
      return pointer.key === expected ? { kind: "ok", key: expected } : { kind: "mismatch" };
    } catch (cause) {
      // Malformed version/key segment: record it here, once, and let the caller treat it as a dangling pointer.
      noteSwallowed("auth.avatar-pointer-version", {
        cause,
        orgId,
        userId,
        version: pointer.version,
      });
      return { kind: "malformed" };
    }
  }

  /** Record a mismatched pointer once; a malformed version was already recorded by the check. */
  function notePointerKeyProblem(
    orgId: string,
    userId: string,
    pointer: AvatarRef,
    kind: "mismatch" | "malformed",
  ): void {
    if (kind === "mismatch") {
      noteSwallowed("auth.avatar-pointer-mismatch", {
        orgId,
        userId,
        version: pointer.version,
      });
    }
  }

  return {
    async login(input) {
      const result = await loginWithCredentials(input);
      if (result.status === "mfa_required") {
        return {
          mfaRequired: true,
          sessionId: result.sessionId,
          sessionToken: result.sessionToken,
          authRequestId: result.authRequestId,
        };
      }
      return {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        expiresIn: result.expiresIn,
        email: result.email,
        displayName: result.displayName,
      };
    },

    verifyMfa: (input) => completeLoginWithTotp(input),

    startTotpEnrollment: ({ userId, userToken }) => startTotpRegistration(userToken, userId),

    confirmTotpEnrollment: async (input) => {
      await verifyTotpRegistration(input.userToken, input.userId, input.code);
    },

    async requestPasswordReset(input) {
      const { slug, userId } = await passwordResetTarget(input);
      // Unknown address: no code, no mail, and the same constant success (no enumeration oracle).
      if (!userId) return;
      if (!setPasswordLinks) {
        console.warn(
          "[auth.requestPasswordReset] set-password delivery is not configured; no reset mail sent",
        );
        return;
      }
      // Known address: issue a fresh code and mail the branded Noname reset link (no `/admin` redirect).
      // A code or mail failure is logged and swallowed: the response must stay the same constant success, or
      // the failure itself becomes an existence oracle. ZITADEL refuses INITIAL users here too (the code
      // request throws `User is not yet initialized`), which is exactly the case that must not become a 503.
      try {
        const sent = await sendPasswordResetEmail({
          orgId: input.orgId,
          userId,
          slug,
          email: input.email,
        });
        console.info("[auth.requestPasswordReset] reset mail", {
          orgId: input.orgId,
          queued: sent.queued,
        });
      } catch (cause) {
        console.warn(
          "[auth.requestPasswordReset] reset link or mail failed; constant success kept:",
          cause instanceof Error ? cause.name : "unknown",
        );
      }
      // Always succeed — do not reveal whether the email exists.
    },

    prepareAdminPasswordReset: passwordResetSettings,

    /**
     * Authenticated admin-initiated reset (strict): the caller supplied the preflight slug, so this path reads only
     * the email lookup and provider code/mail. An absent user is a typed 404 (roster/lookup race); a missing delivery
     * seam, a code-request refusal, or a mail enqueue that throws/returns `queued:false` throws a typed 503. The route
     * audits and returns `{ok:true}` only when this resolves.
     */
    async requestAdminPasswordReset(input: AdminPasswordResetInput) {
      const userId = await findUserIdByEmail(input.orgId, input.email);
      if (!userId) {
        throw new NotFoundError("user", input.email);
      }
      const sent = await sendPasswordResetEmail({
        orgId: input.orgId,
        userId,
        slug: input.slug,
        email: input.email,
      });
      if (!sent.queued) {
        throw new ServiceUnavailableError("Password reset email could not be queued", {
          orgId: input.orgId,
          queued: false,
        });
      }
    },

    async confirmPasswordReset(input) {
      const auth = await loadAuth(input.orgId);
      assertPasswordResetEnabled(auth);
      await setPasswordWithVerificationCode(
        input.orgId,
        input.userId,
        input.verificationCode,
        input.newPassword,
      );
    },

    async register(input) {
      const auth = await loadAuth(input.orgId);
      if (!auth.allowSignUp) {
        throw new ValidationError("signUp", "Sign-up is not enabled for this store");
      }
      if (!auth.allowPassword) {
        throw new ValidationError(
          "signUp",
          "Password sign-up requires email/password login to be enabled",
        );
      }
      const created = await registerHumanUser(input.orgId, input);
      await ensureContact(
        input.orgId,
        {
          userId: created.userId,
          email: input.email,
          givenName: input.givenName,
          familyName: input.familyName,
        },
        "register",
      );
      return created;
    },

    getConfig: publicConfig,

    async updateConfig(orgId, patch, onWrite) {
      const afterWrite = onWrite
        ? (next: { avatarVisibility: string }, executor: TenantSettingsExecutor) =>
            onWrite(next.avatarVisibility, executor)
        : undefined;
      const settings = await tenantSettings.get(orgId);
      const current = normalizeAuthConfig(settings.auth);
      let idpIds = patch.idpIds ? { ...current.idpIds, ...patch.idpIds } : { ...current.idpIds };

      const publishedProviders = await listPublishedAuthProviders(content, orgId);
      const cmsEnabledIds = publishedProviders.filter((p) => p.enabled).map((p) => p.providerId);

      const providersForUpdate = new Set<IdpProviderId>(
        cmsEnabledIds.filter((id): id is IdpProviderId => isBuiltinLoginProvider(id)),
      );
      for (const providerId of IDP_PROVIDER_IDS) {
        if (credentialsFromPatch(providerId, patch)) {
          providersForUpdate.add(providerId);
        }
      }
      if (patch.providers) {
        for (const providerId of patch.providers) {
          if (isBuiltinLoginProvider(providerId)) {
            providersForUpdate.add(providerId as IdpProviderId);
          }
        }
      }

      const patchWithProviders = {
        ...patch,
        providers: [...providersForUpdate],
      };

      for (const providerId of IDP_PROVIDER_IDS) {
        const definition = IDP_PROVIDER_REGISTRY[providerId];
        const resolved = resolveIdpUpdate(providerId, current, patchWithProviders);

        if (resolved.required && !resolved.credentials && !resolved.existingIdpId) {
          throw new ValidationError("credentials", definition.missingCredentialsError);
        }

        if (resolved.credentials) {
          const id = await upsertZitadelIdp(
            orgId,
            definition.zitadelPath,
            definition.label,
            definition.buildPayload(resolved.credentials),
            resolved.existingIdpId,
          );
          idpIds = { ...idpIds, [providerId]: id };
        }
      }

      for (const provider of Object.keys(idpIds)) {
        if (!cmsEnabledIds.includes(provider)) {
          delete idpIds[provider];
        }
      }

      const next = mergeAuthConfig(current, {
        providers: cmsEnabledIds.filter((id) => isBuiltinLoginProvider(id)),
        allowPassword: patch.allowPassword,
        allowSignUp: patch.allowSignUp,
        allowPasswordReset: patch.allowPasswordReset,
        requireMfaForAdmin: patch.requireMfaForAdmin,
        avatarVisibility: patch.avatarVisibility,
        idpIds,
        providerLabels: { ...(current.providerLabels ?? {}) },
        providerIconAssets: { ...(current.providerIconAssets ?? {}) },
      });

      await tenantSettings.upsert(
        orgId,
        {
          // No slug: the site-domain service is its only writer (a stale copy here would revert a rename).
          // No locales/defaultLocale: the locale service owns them, and a stale read here would echo a
          // synthesized/absent default into storage. The store preserves omitted locale fields.
          seo: settings.seo,
          integrations: settings.integrations,
          auth: next,
        },
        afterWrite ? (executor) => afterWrite(next, executor) : undefined,
      );

      return publicConfig(orgId);
    },

    async getSessionStatus(orgId, userId, claims) {
      // Three independent reads, one round of latency. A failed identity read is *not* swallowed (contract §3): a
      // 404 is already normalised to null by the kernel reader (a deleted user is a real answer) and anything else
      // propagates, so an IdP outage cannot arrive at the client as an empty identity.
      //
      // The avatar is deliberately absent from this answer (H1). A profile-photo read used to be two more IdP searches
      // here, which made every session depend on the media pointer and turned a metadata outage into a 503 on every
      // admin page. The account page reads its own avatar from `GET /me/avatar`, which answers from the local
      // projection; `/session` stays a cheap identity + authority read.
      const [auth, mfaEnrolled, idpIdentity] = await Promise.all([
        loadAuth(orgId),
        userHasTotpFactor(orgId, userId),
        findZitadelUserById(orgId, userId),
      ]);
      return {
        userId,
        requireMfaForAdmin: auth.requireMfaForAdmin === true,
        mfaEnrolled,
        // The IdP owns identity; the verified token claims stand in only for a value it did not have.
        email: idpIdentity?.email ?? claims?.email ?? null,
        displayName: idpIdentity?.displayName ?? claims?.displayName ?? null,
        // The tenant policy is read by the same `loadAuth` this method already performs, so surfacing it costs no extra
        // read and the client can word "team" vs "public" truthfully.
        avatarVisibility: auth.avatarVisibility,
      };
    },

    listTeamUsers: loadTeamUsers,

    async listTeamUsersPage(orgId, page) {
      const roster = await loadTeamUsers(orgId);
      const q = normalizeAuthListSearch(page.q);
      const matched = q
        ? roster.filter(
            (row) =>
              row.email.toLowerCase().includes(q) ||
              row.displayName.toLowerCase().includes(q) ||
              row.role.toLowerCase().includes(q),
          )
        : roster;
      return pageSortedRows(matched, page, (row) => [row.userId], {
        codec: options.cursorCodec ?? authCursorCodec(),
        kind: AUTH_TEAM_USERS_CURSOR_KIND,
        fingerprint: authTeamUsersFingerprint(q),
      });
    },

    async inviteTeamUser(orgId, input) {
      const settings = await tenantSettings.get(orgId);
      const slug = settings.slug?.trim();
      if (!slug) {
        throw new ValidationError("slug", "Store slug is required to invite users");
      }

      // ACTIVE user with an in-memory random password; no ZITADEL email (RFC D7 / "no ZITADEL email").
      const { userId } = await inviteHumanUser(orgId, input);
      await ensureContact(
        orgId,
        { userId, email: input.email, givenName: input.givenName, familyName: input.familyName },
        "invite",
      );
      const projectId = zitadelProjectId();
      await upsertUserTeamRole(orgId, projectId, userId, input.role);

      const warnings: InviteWarning[] = [];
      if (notifications) {
        try {
          const fullName = [input.givenName, input.familyName]
            .map((part) => part?.trim())
            .filter(Boolean)
            .join(" ");
          const name = fullName || input.email.split("@")[0] || "there";
          await notifications.notify(orgId, {
            trigger: WELCOME_NOTIFICATION_TEMPLATE_KEY,
            to: input.email,
            userId,
            variables: { name, storeName: slug },
            idempotencyKey: `${WELCOME_NOTIFICATION_TEMPLATE_KEY}:${userId}`,
          });
        } catch (err) {
          // D-034: a missing welcome template is a provisioning/config outcome, not a silent
          // notification failure. Report it as a typed warning on the invite result (the account
          // and its role are already authoritative); every other enqueue failure is likewise named.
          const templateMissing = isMissingNotificationTemplateError(err);
          const warning: InviteWarning = templateMissing
            ? {
                code: "WELCOME_TEMPLATE_MISSING",
                message:
                  "The welcome email was not queued: this tenant has no published welcome notification template. Ask your platform administrator to repair the tenant's notification templates.",
              }
            : {
                code: "WELCOME_NOTIFICATION_FAILED",
                message: "The welcome email was not queued; set-password delivery is unaffected.",
              };
          warnings.push(warning);
          console.warn(
            `[auth.inviteTeamUser] welcome notification not queued (${warning.code}):`,
            err instanceof Error ? `${err.constructor.name}: ${err.message}` : "unknown",
          );
        }
      }

      // Set-password link AFTER the role grant: no live invite link exists for a user without its role.
      // A code/mail failure after user+role creation does not throw and does not strand the account: the
      // user is ACTIVE, Forgot password now works (Noname mail), and the response contract `{userId}` stays.
      if (!setPasswordLinks) {
        console.warn(
          "[auth.inviteTeamUser] set-password delivery is not configured; invite has no emailed link",
        );
        return { userId, ...(warnings.length > 0 ? { warnings } : {}) };
      }
      try {
        const { url } = await setPasswordLinks.issuer.issue({
          orgId,
          userId,
          slug,
          redirect: SET_PASSWORD_INVITE_REDIRECT,
        });
        const sent = await setPasswordLinks.mail.send({
          flow: "team_invite",
          orgId,
          to: input.email,
          slug,
          url,
          userId,
        });
        console.info("[auth.inviteTeamUser] set-password mail", {
          orgId,
          userId,
          queued: sent.queued,
        });
      } catch (cause) {
        console.warn(
          "[auth.inviteTeamUser] set-password link or mail failed; ACTIVE account and role kept:",
          cause instanceof Error ? cause.name : "unknown",
        );
      }

      return { userId, ...(warnings.length > 0 ? { warnings } : {}) };
    },

    async updateTeamUserRole(orgId, userId, role) {
      const projectId = zitadelProjectId();
      await upsertUserTeamRole(orgId, projectId, userId, role);
    },

    deactivateUser: (orgId, userId) => deactivateZitadelUser(orgId, userId),

    reactivateUser: (orgId, userId) => reactivateZitadelUser(orgId, userId),

    unlockUser: (orgId, userId) => unlockZitadelUser(orgId, userId),

    async removeStaffRole(orgId, userId) {
      // "Remove from store" is a grant revocation, not a deletion: replacing the platform-project grant with an
      // empty role set revokes every staff (and vertical) role, while the ZITADEL account and its customer/storefront
      // identity are untouched. This reuses the one project-role writer rather than adding a second write path.
      await upsertUserProjectRoles(orgId, zitadelProjectId(), userId, []);
    },

    async resetMfa(orgId, userId) {
      // Removal *is* the asked-for end state. Do not pre-read the factors: `userHasTotpFactor` swallows every error
      // into `false`, which used to turn a broken factors endpoint into `200 { removed: false }` plus an audit row
      // for a reset that never ran. The adapter normalises only a 404 (already absent) to `false`; anything else
      // propagates.
      return { removed: await removeTotpFactor(orgId, userId) };
    },

    updateProfile: (orgId, userId, input) =>
      updateUserDisplayName(orgId, userId, input.displayName),

    async getTeamUserRole(orgId, userId) {
      // The same roster rule `listTeamUsers` filters on: a ZITADEL project role is an IdP attribute of the person.
      const roleMap = await teamRoleAssignments(orgId, zitadelProjectId());
      return roleMap.get(userId) ?? null;
    },

    async getTeamUserState(orgId, userId) {
      // One user read, not the full roster (which fans out an MFA query per member). A 404 is `resolved: false`; a
      // missing state is `resolved: true, state: null` and is not the same fact as a deactivation.
      const identity = await findZitadelUserById(orgId, userId);
      if (!identity) return { resolved: false, state: null };
      return { resolved: true, state: identity.state };
    },

    getAvatar: (orgId, userId) => avatarPointers.get(orgId, userId),

    async getAvatarImage(orgId, userId, expectedVersion) {
      // One local indexed read. The IdP metadata search that used to run here is gone: the pointer row is written only
      // by the upload route, and a profile-photo read must not depend on ZITADEL being reachable.
      const avatar = await avatarPointers.get(orgId, userId);
      if (!avatar) return null;
      // `?v=` is a cache key, not a capability: a stale version is refused so a cached URL can never resurrect bytes
      // that a replace/delete removed. No version (a direct read) serves the current pointer.
      if (expectedVersion && expectedVersion !== avatar.version) return null;
      // The row is writable by an operator or a migration, so the pointer is not trusted as a path. A key that does not
      // name THIS org/user/version — or a malformed version — is a dangling or injected pointer: record it once with its
      // reason, answer 404 so the client falls back to initials. This is the cross-tenant/cross-user read guard.
      const check = checkPointerKey(orgId, userId, avatar);
      if (check.kind !== "ok") {
        notePointerKeyProblem(orgId, userId, avatar, check.kind);
        return null;
      }
      const object = await avatarStorage.get(check.key);
      if (!object) {
        // A pointer whose object is gone is a broken avatar, not a 500: answer "no image" so the client falls back to
        // initials, and record it -- silence here would make a half-finished replace look healthy.
        noteSwallowed("auth.avatar-object-missing", {
          orgId,
          userId,
          version: avatar.version,
        });
        return null;
      }
      return { ...object, version: avatar.version };
    },

    async uploadAvatar(orgId, userId, input, options) {
      // The route passes the lock's transaction-bound store; the replace read and the upsert must share it so the
      // pointer write never borrows a second pool connection while the org lock holds one (H1 round 3).
      const pointers = options?.pointers ?? avatarPointers;
      // Validate and re-encode *before* touching storage: unreadable, oversized or disallowed bytes never get a key.
      const image = await prepareAvatarImage(input);
      const current = await pointers.get(orgId, userId);

      const stored = await avatarStorage.put({
        orgId,
        userId,
        bytes: image.bytes,
        contentType: image.contentType,
      });

      try {
        // Bytes first, then the local pointer: the authoritative row never names an object that does not exist.
        await pointers.upsert(orgId, userId, stored);
      } catch (cause) {
        // The new object is unreachable without a pointer, so remove it rather than leave an orphan behind; the old
        // pointer (if any) still describes bytes that were never deleted.
        try {
          await avatarStorage.delete(stored.key);
        } catch (cleanup) {
          noteSwallowed("auth.avatar-upload-cleanup", cleanup);
        }
        throw cause;
      }

      // The mirror and the old-object delete are **post-commit** work: the route calls `finalizeAvatarUpload` only
      // after `withOrgLock` resolves. Doing them here would delete the old bytes before the pointer transaction commits;
      // a commit failure would then roll back to the old row whose object is already gone (H1 round 4).
      return { stored, previous: current };
    },

    async finalizeAvatarUpload(orgId, userId, stored, previous) {
      // ZITADEL metadata is portability, not the delivery path (H1): a failed write-through is recorded and the user
      // action still succeeds because the local pointer — the thing every read consults — is already committed.
      try {
        await writeUserAvatar(orgId, userId, stored);
      } catch (cause) {
        noteSwallowed("auth.avatar-metadata-write-through", cause);
      }

      if (previous && previous.key !== stored.key) {
        // Replace = new version + delete old (D7), after the commit. A failed cleanup is recorded, not surfaced:
        // `deleteAllForUser`/remove will collect the remainder. The old key is deleted only after it is verified to
        // name this person; a corrupt row must not delete an arbitrary object.
        const oldKey = checkPointerKey(orgId, userId, previous);
        if (oldKey.kind !== "ok") {
          notePointerKeyProblem(orgId, userId, previous, oldKey.kind);
        } else {
          try {
            await avatarStorage.delete(oldKey.key);
          } catch (cause) {
            noteSwallowed("auth.avatar-replace-delete", cause);
          }
        }
      }
    },

    async discardAvatarUpload(stored) {
      // The pointer transaction did not commit, so no row names this object. Remove it; a failure is recorded and a
      // later remove/sweep collects it.
      try {
        await avatarStorage.delete(stored.key);
      } catch (cause) {
        noteSwallowed("auth.avatar-upload-cleanup", cause);
      }
    },

    async removeAvatar(orgId, userId) {
      const current = await avatarPointers.get(orgId, userId);
      // Pointer first: clearing it stops delivery immediately, so even a failed byte deletion cannot leave the avatar
      // readable. Then the prefix sweep removes every version, including orphans from a failed replace.
      if (current) {
        await avatarPointers.delete(orgId, userId);
        // The stored key is only deleted after it is verified to name this person. A corrupt row is recorded and skipped;
        // the prefix sweep below still collects every object under <org>/<user>.
        const key = checkPointerKey(orgId, userId, current);
        if (key.kind !== "ok") {
          notePointerKeyProblem(orgId, userId, current, key.kind);
        } else {
          try {
            await avatarStorage.delete(key.key);
          } catch (cause) {
            noteSwallowed("auth.avatar-remove-delete", cause);
          }
        }
        // The external mirror is best effort and only touched when a local pointer existed: the row is gone, so a
        // metadata outage cannot resurrect the avatar, and a no-op remove (or a deactivation of someone with no photo)
        // costs no IdP call.
        try {
          await clearUserAvatar(orgId, userId);
        } catch (cause) {
          noteSwallowed("auth.avatar-metadata-clear", cause);
        }
      }
      await avatarStorage.deleteAllForUser(orgId, userId);
      return current;
    },

    getAvatarVisibility: (orgId) => avatarVisibilityFor(orgId),

    async startIdpLogin(input) {
      const auth = await loadAuth(input.orgId);
      const idpId = idpIdForProvider(auth, input.provider);
      if (!idpId) {
        throw new ServiceUnavailableError(
          `Identity provider "${input.provider}" is not configured for this org`,
          { provider: input.provider },
        );
      }

      const authorizeUrl = await buildOAuthAuthorizeUrl({
        orgId: input.orgId,
        clientId: input.clientId,
        redirectUri: input.redirectUri,
        codeChallenge: input.codeChallenge,
        idpId,
      });

      return { authorizeUrl };
    },

    exchangeOAuthCallback: (input) => exchangeAuthorizationCode(input),
  };
}
