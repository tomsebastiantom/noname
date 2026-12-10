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
import { ServiceUnavailableError, ValidationError } from "../../kernel/errors/domain-error";
import { zitadelProjectId } from "../../kernel/runtime/zitadel-project-id";
import { mapWithConcurrency } from "../../platform/concurrency";
import {
  idpIdForProvider,
  isBuiltinLoginProvider,
  listPublishedAuthProviders,
  mergeAuthConfig,
  normalizeAuthConfig,
  resolveLoginProviders,
} from "../documents/contracts";
import type { CommsContactStorage } from "../notifications/contacts";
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
  deactivateUser as deactivateZitadelUser,
  findUserIdByEmail,
  inviteHumanUser,
  listOrgUsers,
  passwordResetUrlTemplate,
  reactivateUser as reactivateZitadelUser,
  registerHumanUser,
  removeTotpFactor,
  requestPasswordResetEmail,
  setPasswordWithVerificationCode,
  updateUserDisplayName,
} from "./adapters/zitadel/users";
import { resolveProviderIconUrls } from "./asset-url";
import { assertPasswordResetEnabled } from "./auth-flow-guards";
import {
  credentialsFromPatch,
  IDP_PROVIDER_IDS,
  IDP_PROVIDER_REGISTRY,
  type IdpProviderId,
  publicProviderLabels,
  resolveIdpUpdate,
} from "./idp-registry";
import type { AuthConfig, IdentityService } from "./ports";

/**
 * The identity service: ZITADEL people, sessions, MFA, password flows, the login configuration and IdP login.
 *
 * Nothing here answers "what may this person do" — that is the authorization service (`authorization-service.ts`).
 * The one place the two meet is `/session`, where the route asks this service for the identity facts and the
 * authorization service for the projection, and returns them as one JSON body (SRV-ID-05).
 */
export function createIdentityService(deps: {
  tenantSettings: TenantSettingsService;
  assets: AssetDocumentService;
  content: Pick<ContentDocumentService, "findByType">;
  notifications?: Pick<NotificationsService, "notify">;
  /**
   * Write-through (RFC-COMMS-001 §4.1): creating a ZITADEL user also creates the comms contact.
   * The contact row is a projection for sending; it must not wait for the first message.
   */
  contacts?: Pick<CommsContactStorage, "upsertContact">;
}): IdentityService {
  const { tenantSettings, assets, content, notifications, contacts } = deps;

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
      providerLabels: publicProviderLabels(providers, providerLabels),
      providerIcons: await resolveProviderIconUrls(orgId, providers, providerIconAssets, assets),
    };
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
      const auth = await loadAuth(input.orgId);
      assertPasswordResetEnabled(auth);
      const settings = await tenantSettings.get(input.orgId);
      const slug = settings.slug?.trim();
      if (!slug) {
        throw new ValidationError("slug", "Store slug is required for password reset emails");
      }

      const userId = await findUserIdByEmail(input.orgId, input.email);
      if (userId) {
        await requestPasswordResetEmail(input.orgId, userId, passwordResetUrlTemplate(slug));
      }
      // Always succeed — do not reveal whether the email exists.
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

    async updateConfig(orgId, patch) {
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
        idpIds,
        providerLabels: { ...(current.providerLabels ?? {}) },
        providerIconAssets: { ...(current.providerIconAssets ?? {}) },
      });

      await tenantSettings.upsert(orgId, {
        // No slug: the site-domain service is its only writer (a stale copy here would revert a rename).
        locales: settings.locales,
        defaultLocale: settings.defaultLocale,
        seo: settings.seo,
        integrations: settings.integrations,
        auth: next,
      });

      return publicConfig(orgId);
    },

    async getSessionStatus(orgId, userId, claims) {
      // Three independent reads, one round of latency. A failed identity read is *not* swallowed (contract §3): a
      // 404 is already normalised to null by the kernel reader (a deleted user is a real answer) and anything else
      // propagates, so an IdP outage cannot arrive at the client as an empty identity.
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
        // Phase 2 (owner decision 2026-12-09 #3): no avatar pointer is resolved yet, so the client renders initials.
        avatarUrl: null,
      };
    },

    async listTeamUsers(orgId) {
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
        mfaEnrolled: mfaMap.get(user.userId) ?? false,
      }));
    },

    async inviteTeamUser(orgId, input) {
      const settings = await tenantSettings.get(orgId);
      const slug = settings.slug?.trim();
      if (!slug) {
        throw new ValidationError("slug", "Store slug is required to invite users");
      }

      const { userId } = await inviteHumanUser(orgId, slug, input);
      await ensureContact(
        orgId,
        { userId, email: input.email, givenName: input.givenName, familyName: input.familyName },
        "invite",
      );
      const projectId = zitadelProjectId();
      await upsertUserTeamRole(orgId, projectId, userId, input.role);

      if (notifications) {
        try {
          const fullName = [input.givenName, input.familyName]
            .map((part) => part?.trim())
            .filter(Boolean)
            .join(" ");
          const name = fullName || input.email.split("@")[0] || "there";
          await notifications.notify(orgId, {
            trigger: "welcome",
            to: input.email,
            userId,
            variables: { name, storeName: slug },
            idempotencyKey: `welcome:${userId}`,
          });
        } catch (err) {
          console.warn("[auth.inviteTeamUser] welcome notification failed:", err);
        }
      }

      return { userId };
    },

    async updateTeamUserRole(orgId, userId, role) {
      const projectId = zitadelProjectId();
      await upsertUserTeamRole(orgId, projectId, userId, role);
    },

    deactivateUser: (orgId, userId) => deactivateZitadelUser(orgId, userId),

    reactivateUser: (orgId, userId) => reactivateZitadelUser(orgId, userId),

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
