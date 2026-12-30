import {
  adminLanguageLocaleSchema,
  adminPanelDraftSchema,
  adminPanelDtoSchema,
  adminPanelListQuerySchema,
  adminPanelSaveSchema,
  adminRevisionCommandSchema,
  adminRouteDraftSchema,
  adminRouteDtoSchema,
  adminRouteListQuerySchema,
  adminRouteSaveSchema,
  agentPageAddressSchema,
  agentTaskStatusSchema,
  BULK_SUBMISSION_MAX,
  commsProviderSchema,
  commsTestEmailInputSchema,
  FORM_PASSWORD_MAX_LENGTH,
  FORM_PASSWORD_MIN_LENGTH,
  flagMutableStatusSchema,
  formDefinitionSchema,
  llmCredentialCreateInputSchema,
  llmCredentialUpdateInputSchema,
  llmModelAvailabilityPatchSchema,
  llmModelCreateInputSchema,
  llmModelRefSchema,
  llmOrgCredentialCreateInputSchema,
  llmOrgMemberPolicyInputSchema,
  llmOrgPolicyInputSchema,
  llmPlatformCredentialGovernanceInputSchema,
  llmPlatformCredentialSetupInputSchema,
  llmPlatformOrgPolicyInputSchema,
  llmPlatformPolicyInputSchema,
  llmPlatformProviderSetupInputSchema,
  llmPlatformProviderSetupPreviewInputSchema,
  llmProviderCreateInputSchema,
  llmProviderModelImportInputSchema,
  llmProviderModelPreviewInputSchema,
  llmProviderUpdateInputSchema,
  missingLocalePolicySchema,
  platformAdminLanguageUpdateSchema,
  SUBMISSION_TAG_MAX_LENGTH,
  SUBMISSION_TAGS_MAX,
  siteLocaleMigrationPreviewQuerySchema,
  siteLocaleMigrationRequestSchema,
  targetingRuleSchema,
} from "@noname/contracts";
import {
  formGenerationContextSchema,
  formPatchSchema,
  generatedFormDefinitionSchema,
} from "@noname/contracts/ai";
import { z } from "zod";

export const adminActionSchemas = {
  loadRoutingLocales: {
    description: "Load the enabled locales used by route-admin filters and previews",
  },
  loadSchedules: {
    description: "Load schedules and the definitions available to create one from",
  },
  createSchedule: {
    params: z.object({
      definition: z.string().min(1),
      pattern: z.string().min(1),
      label: z.string().optional(),
    }),
    description: "Create a schedule for an existing definition",
  },
  runSchedule: {
    params: z.object({ id: z.string().uuid() }),
    description: "Run a schedule now",
  },
  pauseSchedule: {
    params: z.object({ id: z.string().uuid(), paused: z.boolean() }),
    description: "Pause or resume a schedule",
  },
  setSchedulePattern: {
    params: z.object({ id: z.string().uuid(), pattern: z.string().min(1) }),
    description: "Change when a schedule runs",
  },
  setScheduleDryRun: {
    params: z.object({ id: z.string().uuid(), dryRun: z.boolean() }),
    description: "Turn the dry run of a schedule on or off",
  },
  deleteSchedule: {
    params: z.object({ id: z.string().uuid(), confirmMessage: z.string().min(1) }),
    description: "Remove a schedule; its run history is kept",
  },
  loadPlatformTenants: {
    description: "Load every tenant with its provisioning and verdict state",
  },
  createPlatformTenant: {
    params: z.object({
      slug: z.string().min(1),
      /** Required: a tenant is never created without an explicit supported default site language. */
      defaultLocale: z.string().min(2),
      idempotencyKey: z.string().min(8),
      inviteeEmail: z.string().email().optional(),
    }),
    description:
      "Onboard a tenant with a required default site language and optional first-admin invite",
  },
  refreshPlatformOnboarding: {
    params: z.object({ orgId: z.string().min(1) }),
    description:
      "Re-read a tenant's provisioning record for the onboarding result (state, steps, confirmed default)",
  },
  backfillPlatformTenants: {
    description: "Give pre-existing tenants a provisioning record",
  },
  repairPlatformNotificationTemplates: {
    description:
      "Ensure every existing tenant has the notification content type and a published welcome template",
  },
  invitePlatformTenant: {
    params: z.object({ orgId: z.string().min(1), email: z.string().email() }),
    description: "Invite a tenant's first human admin",
  },
  ackPlatformTenant: {
    params: z.object({ orgId: z.string().min(1), reason: z.string().min(3) }),
    description: "Acknowledge an unverified verdict without promoting it",
  },
  promotePlatformTenant: {
    params: z.object({ orgId: z.string().min(1), releaseId: z.string().min(1) }),
    description: "Promote one tenant through the wave path",
  },
  deletePlatformTenant: {
    params: z.object({ orgId: z.string().min(1) }),
    description: "Soft-delete a tenant: hidden from the console, rows retained",
  },
  purgePlatformTenant: {
    params: z.object({ orgId: z.string().min(1), confirmMessage: z.string().min(1) }),
    description: "Permanently remove a soft-deleted tenant's rows and IdP org",
  },
  rollbackPlatformTenant: {
    params: z.object({ orgId: z.string().min(1) }),
    description: "Roll a tenant back to its previous release",
  },
  loadPlatformTenantHistory: {
    params: z.object({ orgId: z.string().min(1) }),
    description: "Load a tenant's release history from its audit stream",
  },

  // Platform-only `Platform LLM` console (`/admin/platform/llm`, LLM RFC §10/§11)
  loadPlatformLlm: {
    description:
      "Load platform providers, platform credentials, models, policy and the selectable organizations",
  },
  previewPlatformLlmProviderSetup: {
    params: llmPlatformProviderSetupPreviewInputSchema,
    description:
      "Test a draft platform provider key and list its models without storing the provider or key",
  },
  createPlatformLlmProviderSetup: {
    params: llmPlatformProviderSetupInputSchema,
    description:
      "Create a platform provider, its key and the selected fetched models in one atomic setup",
  },
  createPlatformLlmCredentialSetup: {
    params: llmPlatformCredentialSetupInputSchema,
    description:
      "Add a key and selected fetched or manual models to an existing platform provider in one atomic setup",
  },
  updatePlatformLlmProvider: {
    params: z.object({
      providerId: z.string().min(1),
      patch: llmProviderUpdateInputSchema,
      clear: z.array(z.enum(["baseUrl"])).optional(),
    }),
    description: "Update a platform LLM provider (name, kind, base URL, status)",
  },
  setPlatformLlmProviderStatus: {
    params: z.object({
      providerId: z.string().min(1),
      status: z.enum(["active", "disabled"]),
    }),
    description: "Retire (disable) or reactivate a platform LLM provider",
  },
  createPlatformLlmCredential: {
    params: llmCredentialCreateInputSchema,
    description: "Create a platform-funded LLM credential (key stored in Vault)",
  },
  updatePlatformLlmCredential: {
    params: z.object({
      credentialId: z.string().min(1),
      patch: llmCredentialUpdateInputSchema,
      clear: z.array(z.enum(["defaultModel", "modelAllowlist"])).optional(),
    }),
    description: "Update a platform credential's label, allowlist, default model and limits",
  },
  governPlatformLlmCredential: {
    params: z.object({
      credentialId: z.string().min(1),
      patch: llmPlatformCredentialGovernanceInputSchema,
      clear: z.array(z.enum(["expiresAt", "disabledReason"])).optional(),
    }),
    description:
      "Update platform credential governance (funding, trial, expiry, disabled reason; no status)",
  },
  setPlatformLlmCredentialStatus: {
    params: z.object({
      credentialId: z.string().min(1),
      status: z.enum(["active", "disabled"]),
      reason: z.string().optional(),
    }),
    description: "Enable or disable a platform credential",
  },
  rotatePlatformLlmCredential: {
    params: z.object({
      credentialId: z.string().min(1),
      apiKey: z.string().trim().min(8),
    }),
    description: "Rotate a platform credential's key in Vault",
  },
  revokePlatformLlmCredential: {
    params: z.object({
      credentialId: z.string().min(1),
      reason: z.string().optional(),
    }),
    description: "Revoke a platform credential (irreversible)",
  },
  testPlatformLlmCredential: {
    params: z.object({
      credentialId: z.string().min(1),
      apiKey: z.string().optional(),
    }),
    description: "Test a stored platform credential against its provider endpoint",
  },
  refreshPlatformLlmCredentialModels: {
    params: z.object({ credentialId: z.string().min(1) }),
    description: "Fetch the provider's model list through a platform credential",
  },
  addPlatformLlmModel: {
    params: llmModelCreateInputSchema,
    description: "Add a manual model to a platform provider's catalogue",
  },
  setPlatformLlmModelAvailability: {
    params: llmModelAvailabilityPatchSchema,
    description: "Toggle a platform model's availability",
  },
  setPlatformLlmDefaultCredential: {
    params: z.object({ credentialId: z.string().min(1) }),
    description: "Set the platform policy's default platform credential",
  },
  savePlatformLlmPolicy: {
    params: z.object({
      patch: llmPlatformPolicyInputSchema,
      clear: z
        .array(
          z.enum([
            "defaultModel",
            "defaultCredentialId",
            "allowedModels",
            "allowedProviders",
            "alertThresholds",
          ]),
        )
        .optional(),
    }),
    description: "Update the platform LLM policy (defaults, allowlists, limit defaults, hard caps)",
  },
  loadPlatformOrgLlm: {
    params: z.object({ orgId: z.string().min(1) }),
    description: "Load one selectable organization's override, effective preview and usage",
  },
  savePlatformOrgLlmPolicy: {
    params: z.object({
      orgId: z.string().min(1),
      patch: llmPlatformOrgPolicyInputSchema,
      clear: z
        .array(
          z.enum([
            "fundingOverride",
            "defaultModel",
            "allowedModels",
            "allowedProviders",
            "credentialIds",
            "trialEnd",
            "expiresAt",
            "reason",
            "alertThresholds",
          ]),
        )
        .optional(),
    }),
    description: "Create or update a selectable organization's LLM override",
  },
  deletePlatformOrgLlmPolicy: {
    params: z.object({ orgId: z.string().min(1) }),
    description: "Delete a selectable organization's LLM override",
  },
  reloadPlatformOrgUsage: {
    params: z.object({
      orgId: z.string().min(1),
      credentialId: z.string().min(1).optional(),
    }),
    description: "Reload a selectable organization's first usage page",
  },
  nextPlatformOrgUsagePage: {
    description: "Load the next usage page for the selected organization",
  },
  previousPlatformOrgUsagePage: {
    description: "Return to the previous usage page for the selected organization",
  },
  loadAuthSettings: {
    description: "Load auth configuration and provider state for admin settings",
  },
  // Account-level preferences: the signed-in caller's self-service resource; the platform fallback
  // remains a separate operator policy.
  loadUserPreferences: {
    description:
      "Load the signed-in user's account preferences and display-language context from the seeded admin packs",
  },
  saveDisplayLanguage: {
    // Optional so json-render's dropped-literal-null path ("Use platform default") still reaches
    // the handler; the handler treats an absent value as the explicit clear action. The self API
    // PATCH body is stricter (at least one known preference field).
    params: z.strictObject({
      displayLocale: adminLanguageLocaleSchema.nullable().optional(),
    }),
    description:
      "Save or clear (null) the signed-in user's own display language; refreshes the caller's admin labels",
  },
  loadPlatformAdminLanguage: {
    description: "Load the platform admin-UI fallback language and the seeded admin packs",
  },
  savePlatformAdminLanguage: {
    params: platformAdminLanguageUpdateSchema,
    description:
      "Save or clear (null) the platform-wide admin-UI fallback language; refreshes the caller's admin labels",
  },
  loadSiteLocales: {
    params: z
      .object({
        /** Set by the platform console; the tenant panel edits its own site. */
        orgId: z.string().min(1).nullable().optional(),
      })
      .optional(),
    description:
      "Load a tenant's locale registry and missing-page policy (the platform override binds orgId)",
  },
  saveSiteLocales: {
    params: z.object({
      orgId: z.string().min(1).nullable().optional(),
      locales: z.array(z.string()),
      /**
       * Initial-set only: sent when an unconfigured tenant (`defaultLocale: null`) sets its first
       * default. A configured tenant never sends it — that change is the guided migration.
       */
      defaultLocale: z.string().min(2).max(35).optional(),
      missingLocalePolicy: missingLocalePolicySchema,
    }),
    description:
      "Save the locale registry and missing-page policy; optionally set the initial default for an unconfigured tenant (configured defaults change only through the migration)",
  },
  previewDefaultLocaleMigration: {
    params: z.object({
      orgId: z.string().min(1).nullable().optional(),
      ...siteLocaleMigrationPreviewQuerySchema.shape,
    }),
    description: "Preview the URL changes and conflicts of moving the default locale",
  },
  applyDefaultLocaleMigration: {
    params: z.object({
      orgId: z.string().min(1).nullable().optional(),
      ...siteLocaleMigrationRequestSchema.shape,
    }),
    description: "Apply a reviewed default-locale migration pinned by its preview digest",
  },
  loadLayoutAdmin: {
    params: z
      .object({
        templateName: z.string().optional(),
        segment: z.string().optional(),
      })
      .optional(),
    description:
      "Load one layout template editor with the routes that use it, the tenant default locale, and the current permission projection",
  },
  loadLayoutUsedByRoutes: {
    params: z.object({
      templateName: z.string().min(1),
      cursor: z.string().nullable().optional(),
    }),
    description: "Load the next page of routes that use a layout template",
  },
  loadContentPickerOptions: {
    params: z.object({
      key: z.string().min(1),
      locale: z.string().optional(),
      q: z.string().optional(),
    }),
    description: "Load the first page of a searchable content-entry picker (catalog-owned fetch)",
  },
  nextContentPickerOptionsPage: {
    params: z.object({ key: z.string().min(1) }),
    description: "Load the next page of a content-entry picker",
  },
  previousContentPickerOptionsPage: {
    params: z.object({ key: z.string().min(1) }),
    description: "Return to the previous page of a content-entry picker",
  },
  resolveContentPickerSelection: {
    params: z.object({
      key: z.string().min(1),
      contentRef: z.string().nullable().optional(),
      locale: z.string().optional(),
    }),
    description: "Resolve the human label of the currently selected content entry picker value",
  },
  loadLoginBranding: {
    params: z
      .object({
        segment: z.string().optional(),
      })
      .optional(),
    description: "Load login branding settings for admin editor",
  },
  saveLoginBranding: {
    params: z.object({
      values: z.object({
        layout: z.enum(["centered", "split"]),
        brandTitle: z.string(),
        brandSubtitle: z.string(),
        title: z.string(),
        subtitle: z.string(),
        logoUrl: z.string(),
        footerText: z.string(),
      }),
    }),
    description: "Save login branding settings",
  },
  saveAuthConfig: {
    params: z.object({
      allowPassword: z.boolean(),
      allowSignUp: z.boolean().optional(),
      allowPasswordReset: z.boolean().optional(),
      requireMfaForAdmin: z.boolean().optional(),
      googleOAuth: z
        .object({
          clientId: z.string().min(1),
          clientSecret: z.string().min(1),
        })
        .optional(),
      githubOAuth: z
        .object({
          clientId: z.string().min(1),
          clientSecret: z.string().min(1),
        })
        .optional(),
      appleOAuth: z
        .object({
          clientId: z.string().min(1),
          teamId: z.string().min(1),
          keyId: z.string().min(1),
          privateKey: z.string().min(1),
        })
        .optional(),
    }),
    description:
      "Save per-org auth settings and register IdPs in ZITADEL when credentials provided",
  },
  saveContentEntry: {
    params: z.object({
      contentType: z.string().min(1),
      id: z.string().min(1),
      schema: z.object({
        fields: z.array(
          z.object({
            key: z.string(),
            type: z.string(),
            required: z.boolean(),
            isLocalizable: z.boolean(),
            label: z.string(),
          }),
        ),
      }),
      values: z.record(z.string(), z.string()),
      locale: z.string().optional(),
    }),
    description: "Save a CMS content entry draft",
  },
  publishContentEntry: {
    params: z.object({
      contentType: z.string().min(1),
      id: z.string().min(1),
    }),
    description: "Publish a CMS content entry",
  },
  createContentEntry: {
    params: z.object({
      contentType: z.string().min(1),
      schema: z.object({
        fields: z.array(
          z.object({
            key: z.string(),
            type: z.string(),
            required: z.boolean(),
            isLocalizable: z.boolean(),
            label: z.string(),
          }),
        ),
      }),
      values: z.record(z.string(), z.string()),
      locale: z.string().optional(),
    }),
    description: "Create a new CMS content entry",
  },
  deleteContentEntry: {
    params: z.object({
      contentType: z.string().min(1),
      id: z.string().min(1),
    }),
    description: "Delete a CMS content entry",
  },
  loadContentEntryFields: {
    params: z.object({
      contentType: z.string().min(1),
      id: z.string().min(1),
      locale: z.string().optional(),
    }),
    description: "Load one content entry's resolved field values for the content admin",
  },
  loadContentBackrefs: {
    params: z.object({
      documentId: z.string().min(1),
    }),
    description: "Load the documents that still reference a content entry before deleting it",
  },
  loadDocumentShare: {
    params: z.object({
      documentId: z.string().min(1),
      slot: z.enum(["editor", "publisher"]),
    }),
    description: "Load direct document share members and team candidates",
  },
  grantDocumentShare: {
    params: z.object({
      documentId: z.string().min(1),
      slot: z.enum(["editor", "publisher"]),
      userId: z.string().min(1),
    }),
    description: "Grant direct document editor or publisher access",
  },
  revokeDocumentShare: {
    params: z.object({
      documentId: z.string().min(1),
      slot: z.enum(["editor", "publisher"]),
      userId: z.string().min(1),
    }),
    description: "Revoke direct document editor or publisher access",
  },
  loadMediaAssets: {
    description: "Load asset library for media field picker",
  },
  loadContentAsset: {
    params: z.object({
      assetId: z.string(),
    }),
    description: "Load one media asset's preview metadata for a media field",
  },
  uploadContentAsset: {
    params: z.object({
      file: z.unknown(),
      requestId: z.string().min(1),
    }),
    description:
      "Upload one rich-text asset; the handler owns the multipart call and writes the result to state",
  },
  saveLayoutEntry: {
    params: z.object({
      id: z.string().min(1),
      specJson: z.string().min(2),
      contentRef: z.string().nullable().optional(),
      collectionId: z.string().nullable().optional(),
    }),
    description: "Save a layout template (json-render spec JSON); the server keeps its status",
  },
  refreshLayoutAdminSession: {
    description: "Re-read the session permissions for the layout editor without reloading its spec",
  },
  publishLayoutEntry: {
    params: z.object({
      id: z.string().min(1),
    }),
    description: "Publish a layout template",
  },
  changeTeamUsersPage: {
    params: z.object({ direction: z.enum(["next", "previous"]) }),
    description: "Move the team roster cursor page forward or back through saved cursor history",
  },
  inviteTeamUser: {
    params: z.object({
      email: z.string().email(),
      givenName: z.string().optional(),
      familyName: z.string().optional(),
      role: z.enum(["admin", "editor"]),
    }),
    description: "Invite a team member and assign a role",
  },
  updateTeamUserRole: {
    params: z.object({
      userId: z.string().min(1),
      role: z.enum(["admin", "editor"]),
    }),
    description: "Update a team member role",
  },
  /**
   * L59's lifecycle vocabulary. Each name matches a `teamRouteTable` descriptor and a handler in
   * `client/src/core/actions/team.ts`; the server route keeps its own guard (last admin, access-manager cap, 409
   * state), and the client disables a control only as an affordance.
   */
  deactivateTeamUser: {
    params: z.object({ userId: z.string().min(1) }),
    description: "Deactivate a team member: blocks sign-in and keeps their account and content",
  },
  reactivateTeamUser: {
    params: z.object({ userId: z.string().min(1) }),
    description: "Reactivate a deactivated team member",
  },
  unlockTeamUser: {
    params: z.object({ userId: z.string().min(1) }),
    description: "Lift a ZITADEL lockout for a LOCKED team member",
  },
  removeTeamUserFromStore: {
    params: z.object({ userId: z.string().min(1) }),
    description: "Remove a person from the store: revokes the staff role, keeps the account",
  },
  resetTeamUserMfa: {
    params: z.object({ userId: z.string().min(1) }),
    description: "Remove a team member's TOTP factor so they can enrol a new authenticator",
  },
  sendTeamUserPasswordReset: {
    params: z.object({ userId: z.string().min(1) }),
    description: "Send a team member the existing self-service password-reset email",
  },
  updateTeamUserProfile: {
    params: z.object({
      userId: z.string().min(1),
      displayName: z.string().trim().min(1).max(200),
    }),
    description: "Change a team member's display name (manager route; an admin capability)",
  },
  updateOwnProfile: {
    params: z.object({ displayName: z.string().trim().min(1).max(200) }),
    description:
      "Change the signed-in person's own display name — the target is the session, not a parameter",
  },
  loadRoutingPage: {
    params: z.object({
      id: z.string().min(1),
    }),
    description: "Load one route document",
  },
  saveRoutingPage: {
    params: z.object({
      id: z.string().min(1).optional(),
      path: z.string().min(1),
      locale: z.string().min(1),
      layoutRef: z.string().min(1),
      contentRef: z.string().nullable().optional(),
    }),
    description: "Create or update a route document",
  },
  mintRoutePreviewSession: {
    params: z.object({
      locale: z.string().nullable().optional(),
    }),
    description:
      "Mint the signed preview session for a route locale before opening its visual editor",
  },
  loadSessionsAdmin: {
    params: z.object({
      from: z.string().min(1),
      to: z.string().min(1),
      q: z.string().optional(),
      cursor: z.string().optional(),
    }),
    description: "Load the Sessions list for a concrete window; the URL owns the cursor",
  },
  loadSessionDetail: {
    params: z.object({
      sessionId: z.string().min(1),
      from: z.string().min(1),
      to: z.string().min(1),
    }),
    description: "Load one session's identity, window, sections and replay metadata when permitted",
  },
  loadSessionTimeline: {
    params: z.object({
      sessionId: z.string().min(1),
      from: z.string().min(1),
      to: z.string().min(1),
      cursor: z.string().optional(),
    }),
    description: "Load the deduplicated event/error/request timeline for one session",
  },
  loadSessionErrors: {
    params: z.object({
      sessionId: z.string().min(1),
      from: z.string().min(1),
      to: z.string().min(1),
      cursor: z.string().optional(),
    }),
    description: "Load sanitized error occurrences attributed to one session",
  },
  loadSessionRequests: {
    params: z.object({
      sessionId: z.string().min(1),
      from: z.string().min(1),
      to: z.string().min(1),
      cursor: z.string().optional(),
      outcome: z.enum(["ok", "error", "rejected"]).optional(),
      route: z.string().optional(),
      minDurationMs: z.number().int().nonnegative().optional(),
      maxDurationMs: z.number().int().nonnegative().optional(),
      traceId: z.string().optional(),
    }),
    description: "Load request trace summaries started in one session",
  },
  playSessionReplay: {
    params: z.object({
      sessionId: z.string().min(1),
      storageKeys: z.array(z.string().min(1)),
    }),
    description: "Load and merge a session's replay chunks for playback",
  },
  clearSessionReplay: {
    description: "Clear the current replay player state",
  },
  loadSessionsReplayPrivacy: {
    description:
      "Read the deployment's effective replay sampling and masking policy from the browser SDK configuration",
  },
  loadSessionReplayRetention: {
    description: "Read the tenant's replay retention policy and its storage usage",
  },
  saveSessionReplayRetention: {
    params: z
      .object({
        retentionDays: z.number().int().min(1).max(3650).optional(),
        maxBytes: z.number().int().min(52_428_800).max(1_099_511_627_776).optional(),
      })
      .refine((value) => value.retentionDays !== undefined || value.maxBytes !== undefined, {
        message: "set retentionDays, maxBytes, or both",
      }),
    description: "Save the tenant's replay retention window and storage cap (tenant:manage)",
  },
  applySessionReplayRetention: {
    description: "Run the replay retention purge now (tenant:manage)",
  },
  loadRequestsAdmin: {
    params: z.object({
      from: z.string().min(1),
      to: z.string().min(1),
      cursor: z.string().optional(),
      outcome: z.enum(["ok", "error", "rejected"]).optional(),
      route: z.string().optional(),
      minDurationMs: z.number().int().nonnegative().optional(),
      maxDurationMs: z.number().int().nonnegative().optional(),
      traceId: z.string().optional(),
      sessionId: z.string().optional(),
    }),
    description: "Load the Requests trace-summary list for a concrete window",
  },
  loadRequestTrace: {
    params: z.object({
      traceId: z.string().regex(/^[0-9a-f]{32}$/, "traceId must be a 32-character trace id"),
      from: z.string().optional(),
      to: z.string().optional(),
    }),
    description: "Load one request trace with its span waterfall",
  },
  loadAnalyticsAdmin: {
    params: z
      .object({
        tab: z.enum(["events", "people"]).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        eventType: z.string().optional(),
        eventSource: z.enum(["frontend", "server"]).optional(),
        /** A verified user id or an email the server resolves through the identity directory. */
        query: z.string().optional(),
        session: z.string().optional(),
        pageSize: z.union([z.literal(25), z.literal(50), z.literal(100)]).optional(),
        includeInternal: z.boolean().optional(),
      })
      .optional(),
    description:
      "Load the Analytics overview, or a person's sessions and one session's event timeline",
  },
  nextAnalyticsEventsPage: {
    description: "Load the next page of analytics events in the current filtered stream",
  },
  previousAnalyticsEventsPage: {
    description: "Return to the previous page of analytics events",
  },
  nextAnalyticsSessionsPage: {
    description: "Load the next page of a person's analytics sessions",
  },
  previousAnalyticsSessionsPage: {
    description: "Return to the previous page of a person's analytics sessions",
  },
  nextAnalyticsTimelinePage: {
    description: "Load the next page of the selected session's event timeline",
  },
  previousAnalyticsTimelinePage: {
    description: "Return to the previous page of the selected session's event timeline",
  },
  loadErrorsAdmin: {
    params: z
      .object({
        from: z.string().optional(),
        to: z.string().optional(),
        q: z.string().optional(),
        type: z.string().optional(),
        status: z.enum(["open", "resolved", "snoozed"]).optional(),
        release: z.string().optional(),
        service: z.string().optional(),
      })
      .optional(),
    description: "Load unified error issues for this org with status/release/service filters",
  },
  nextErrorsPage: {
    description: "Load the next page of grouped error issues",
  },
  previousErrorsPage: {
    description: "Return to the previous page of grouped error issues",
  },
  loadErrorDetail: {
    params: z.object({
      issueId: z.string().regex(/^[a-f0-9]{64}$/, "issueId must be a fingerprint"),
      from: z.string().optional(),
      to: z.string().optional(),
    }),
    description: "Load one error issue and its latest reports",
  },
  setErrorIssueStatus: {
    params: z
      .object({
        issueId: z.string().regex(/^[a-f0-9]{64}$/, "issueId must be a fingerprint"),
        status: z.enum(["open", "resolved", "snoozed"]),
        snoozedUntil: z.string().optional(),
        from: z.string().optional(),
        to: z.string().optional(),
      })
      .refine((value) => value.status !== "snoozed" || !!value.snoozedUntil, {
        message: "snoozedUntil is required when snoozing an issue",
      }),
    description: "Resolve, reopen or snooze an error issue",
  },
  listFlags: {
    description: "List feature flags for this org",
  },
  retryFlags: {
    description: "Retry the current feature flags list and count read",
  },
  firstFlagsPage: {
    description: "Load the first cursor page of feature flags",
  },
  nextFlagsPage: {
    description: "Load the next cursor page of feature flags",
  },
  previousFlagsPage: {
    description: "Return to the previous cursor page of feature flags",
  },
  loadFlagDetail: {
    params: z.object({
      flagId: z.string().min(1),
    }),
    description: "Load one feature flag for the detail editor",
  },
  clearFlagDetail: {
    description: "Close the feature flag detail and clear its transient state",
  },
  loadFlagHistory: {
    params: z.object({
      flagId: z.string().min(1),
    }),
    description: "Load the first page of one flag's evaluation history",
  },
  nextFlagHistoryPage: {
    params: z.object({
      flagId: z.string().min(1),
    }),
    description: "Load the next cursor page of the selected flag's evaluation history",
  },
  previousFlagHistoryPage: {
    params: z.object({
      flagId: z.string().min(1),
    }),
    description: "Return to the previous cursor page of the selected flag's evaluation history",
  },
  loadFlagRevisions: {
    params: z.object({
      flagId: z.string().min(1),
      from: z.string().optional(),
      to: z.string().optional(),
      actor: z.string().optional(),
      action: z.string().optional(),
      changedField: z.string().optional(),
    }),
    description: "Load the first page of one flag's edit history with filters",
  },
  refreshFlagRevisions: {
    params: z.object({ flagId: z.string().min(1) }),
    description: "Refetch the current view of the selected flag's edit history after a mutation",
  },
  nextFlagRevisionsPage: {
    params: z.object({ flagId: z.string().min(1) }),
    description: "Load the next cursor page of the selected flag's edit history",
  },
  previousFlagRevisionsPage: {
    params: z.object({ flagId: z.string().min(1) }),
    description: "Return to the previous cursor page of the selected flag's edit history",
  },
  loadFlagLifecycle: {
    params: z.object({ flagId: z.string().min(1) }),
    description: "Load owner, usage, and stale state for the selected flag",
  },
  claimFlagOwner: {
    params: z.object({ flagId: z.string().min(1) }),
    description: "Assign the selected flag to the signed-in user",
  },
  clearFlagOwner: {
    params: z.object({ flagId: z.string().min(1) }),
    description: "Clear the selected flag's owner",
  },
  unarchiveFlag: {
    params: z.object({ flagId: z.string().min(1) }),
    description: "Unarchive the flag into the off state; turning it on remains explicit",
  },
  updateFlag: {
    params: z.object({
      flagId: z.string().min(1),
      description: z.string().optional(),
      defaultValue: z.unknown().optional(),
      offValue: z.unknown().optional(),
      targeting: z.array(targetingRuleSchema).optional(),
      schemaId: z.string().nullable().optional(),
      variantId: z.string().nullable().optional(),
      status: flagMutableStatusSchema.optional(),
    }),
    description:
      "Update a feature flag's description, default/off value, targeting, scope, or status",
  },
  archiveFlag: {
    params: z.object({
      flagId: z.string().min(1),
    }),
    description: "Archive a feature flag",
  },
  previewFlag: {
    params: z.object({
      flagId: z.string().min(1),
      subjectKind: z.enum(["account", "session", "global"]),
      subjectKey: z.string().min(1),
    }),
    description: "Preview one feature flag for a subject without writing history",
  },
  loadAudiencesAdmin: {
    description: "Load registered audience activities and tenant definitions",
  },
  nextAudienceDefinitionsPage: {
    description: "Load the next cursor page of audience definitions",
  },
  previousAudienceDefinitionsPage: {
    description: "Return to the previous cursor page of audience definitions",
  },
  loadAudienceBindings: {
    params: z.object({ audienceKey: z.string().min(1) }),
    description: "Load versioned bindings and published experience variants for an audience",
  },
  createAudience: {
    params: z.object({ key: z.string().min(2).max(64) }),
    description: "Create a stable tenant-owned audience definition",
  },
  createAudienceVersion: {
    params: z.object({
      audienceKey: z.string().min(1),
      activityType: z.string().min(1),
      activityVersion: z.number().int().positive(),
      condition: z.object({
        field: z.string().min(1),
        operator: z.enum(["equals", "notEquals", "in", "gt", "gte", "lt", "lte", "exists"]),
        value: z.unknown().optional(),
      }),
      action: z.enum(["assign", "remove"]),
      expiry: z
        .object({ afterMs: z.number().positive() })
        .or(z.object({ untilRevoked: z.literal(true) })),
    }),
    description: "Create an immutable draft audience rule version",
  },
  validateAudienceVersion: {
    params: z.object({ audienceKey: z.string().min(1), version: z.number().int().positive() }),
    description: "Validate a draft rule without recording sample membership",
  },
  activateAudienceVersion: {
    params: z.object({ audienceKey: z.string().min(1), version: z.number().int().positive() }),
    description: "Activate a validated audience rule version",
  },
  archiveAudience: {
    params: z.object({ audienceKey: z.string().min(1) }),
    description: "Archive a tenant audience definition",
  },
  createAudienceBinding: {
    params: z.object({
      audienceKey: z.string().min(1),
      input: z.object({
        pageKey: z.string().min(1),
        locale: z.string().nullable().optional(),
        schemaId: z.string().min(1),
        variantId: z.string().min(1),
        goalEvent: z.string().min(2),
        attributionWindowDays: z.number().finite().min(1).max(30),
      }),
    }),
    description: "Create a draft page and locale scoped experience binding",
  },
  activateAudienceBinding: {
    params: z.object({ audienceKey: z.string().min(1), version: z.number().int().positive() }),
    description: "Activate a versioned audience experience binding",
  },
  loadAudiencePerformance: {
    params: z.object({ audienceKey: z.string().min(1) }),
    description: "Load optional aggregate-only audience outcome metrics",
  },
  // Tenant AI console (`/admin/settings/ai`, LLM RFC §6.4/§8/§10).
  // `clear` names top-level nullable fields that must be sent as explicit `null` (json-render maps a
  // top-level `null` action param to `undefined`, which JSON.stringify drops); nested `null`s inside
  // `patch` — limits dimensions, per-provider/scoped entries — pass through and clear as usual.
  loadLlmSettings: {
    description:
      "Load providers, BYOK credentials, models, org policy, effective policy, members and usage",
  },
  createLlmProvider: {
    params: llmProviderCreateInputSchema,
    description: "Create an organization-owned LLM provider",
  },
  updateLlmProvider: {
    params: z.object({
      providerId: z.string().min(1),
      patch: llmProviderUpdateInputSchema,
      clear: z.array(z.enum(["baseUrl"])).optional(),
    }),
    description: "Update an organization-owned LLM provider",
  },
  createLlmCredential: {
    // `importModels` is client-action orchestration only (D-039): the handler imports these
    // preview-selected models in ONE batch call before building the strict server wire body.
    params: llmOrgCredentialCreateInputSchema.extend({
      importModels: z
        .array(
          z.object({
            modelId: z.string().trim().min(1),
            displayName: z.string().nullable().optional(),
          }),
        )
        .optional(),
    }),
    description:
      "Create a BYOK API key after importing any fetched model rows it references in one batch",
  },
  updateLlmCredential: {
    params: z.object({
      credentialId: z.string().min(1),
      patch: llmCredentialUpdateInputSchema,
      clear: z.array(z.enum(["defaultModel", "modelAllowlist"])).optional(),
    }),
    description:
      "Update a BYOK key's label, allowlist, default model and limits (no governance fields)",
  },
  rotateLlmCredential: {
    params: z.object({
      credentialId: z.string().min(1),
      apiKey: z.string().trim().min(8),
    }),
    description: "Rotate a BYOK key in Vault",
  },
  disableLlmCredential: {
    params: z.object({ credentialId: z.string().min(1), reason: z.string().optional() }),
    description: "Disable a BYOK key",
  },
  enableLlmCredential: {
    params: z.object({ credentialId: z.string().min(1) }),
    description: "Enable a disabled BYOK key",
  },
  revokeLlmCredential: {
    params: z.object({ credentialId: z.string().min(1), reason: z.string().optional() }),
    description: "Revoke a BYOK key (irreversible; the Vault secret is retired)",
  },
  testLlmCredential: {
    params: z.object({
      credentialId: z.string().min(1),
      apiKey: z.string().optional(),
    }),
    description: "Test a stored BYOK key against its provider endpoint",
  },
  previewLlmProviderModels: {
    params: llmProviderModelPreviewInputSchema.extend({ providerId: z.string().min(1) }),
    description:
      "Preview the models a provider lists for a draft key (read-only; stores neither key nor models)",
  },
  refreshLlmCredentialModels: {
    params: z.object({ credentialId: z.string().min(1) }),
    description: "Fetch the provider's model list through a BYOK key",
  },
  addLlmModel: {
    params: llmModelCreateInputSchema,
    description: "Add a manual model to an organization-owned provider's catalogue",
  },
  importLlmProviderModels: {
    params: llmProviderModelImportInputSchema.extend({ providerId: z.string().min(1) }),
    description:
      "Import preview-selected models into an organization-owned provider's catalogue as fetched rows in one batch",
  },
  setLlmModelAvailability: {
    params: llmModelAvailabilityPatchSchema,
    description: "Toggle an organization-owned model's availability",
  },
  saveLlmOrgPolicy: {
    params: z.object({
      patch: llmOrgPolicyInputSchema,
      clear: z
        .array(z.enum(["defaultModel", "allowedModels", "defaultCredentialId", "alertThresholds"]))
        .optional(),
    }),
    description:
      "Update the organization LLM policy (field-wise nested merge; null clears; all-or-nothing validation)",
  },
  loadLlmMemberPolicy: {
    params: z.object({ userId: z.string().min(1) }),
    description: "Load one team member's LLM policy (null = organization defaults apply)",
  },
  saveLlmMemberPolicy: {
    params: z.object({
      userId: z.string().min(1),
      patch: llmOrgMemberPolicyInputSchema,
      clear: z.array(z.enum(["allowedModels", "defaultModel", "defaultCredentialId"])).optional(),
    }),
    description: "Create or update one team member's LLM policy",
  },
  loadLlmUsage: {
    params: z
      .object({
        scope: z.enum(["org", "own"]).optional(),
        credentialId: z.string().min(1).optional(),
      })
      .optional(),
    description: "Load the first page of LLM usage (own or org scope; optional BYOK key filter)",
  },
  nextLlmUsagePage: {
    description: "Load the next LLM usage page (explicit period binding on the cursor)",
  },
  previousLlmUsagePage: {
    description: "Return to the previous LLM usage page",
  },
  loadIntegrationsComms: {
    description: "Load comms integration settings (flags only, no secrets)",
  },
  loadCommsDeliveries: {
    params: z
      .object({
        status: z.string().optional(),
        limit: z.number().int().positive().optional(),
      })
      .optional(),
    description: "Load recent email delivery log for this org",
  },
  nextCommsDeliveriesPage: {
    description: "Load the next email delivery page through the shared cursor pager",
  },
  previousCommsDeliveriesPage: {
    description: "Return to the previous email delivery page",
  },
  reloadCommsDeliveries: {
    params: z
      .object({
        status: z.string().optional(),
        limit: z.number().int().positive().optional(),
      })
      .optional(),
    description: "Reload the current email delivery page",
  },
  loadCommsContacts: {
    params: z
      .object({
        limit: z.number().int().min(1).max(200).optional(),
      })
      .optional(),
    description: "Load people this org can message, with consent and suppression state",
  },
  nextCommsContactsPage: { description: "Load the next comms contact page" },
  previousCommsContactsPage: { description: "Return to the previous comms contact page" },
  reloadCommsContacts: {
    params: z.object({ limit: z.number().int().min(1).max(200).optional() }).optional(),
    description: "Reload the current comms contact page",
  },
  loadCommsObserveReport: {
    description: "Load what observe mode would have blocked, grouped by reason",
  },
  withdrawCommsConsent: {
    params: z.object({ contactId: z.string() }),
    description: "Withdraw marketing consent for one person",
  },
  deleteCommsContact: {
    params: z.object({ contactId: z.string() }),
    description: "Soft-delete a person: address removed, history kept",
  },
  explainCommsContact: {
    params: z.object({
      contactId: z.string(),
      channel: z.enum(["email", "sms", "push", "in_app"]),
      purpose: z.enum(["transactional", "service", "marketing"]),
    }),
    description: "Ask the gate why a message to this person would or would not send",
  },
  loadCommsInbox: {
    params: z
      .object({
        unreadOnly: z.boolean().optional(),
        limit: z.number().int().positive().optional(),
      })
      .optional(),
    description: "Load in-app notification inbox for the signed-in admin user",
  },
  nextCommsInboxPage: { description: "Load the next admin inbox page" },
  previousCommsInboxPage: { description: "Return to the previous admin inbox page" },
  reloadCommsInbox: {
    params: z
      .object({ unreadOnly: z.boolean().optional(), limit: z.number().int().positive().optional() })
      .optional(),
    description: "Reload the current admin inbox page",
  },
  markCommsInboxRead: {
    params: z.object({
      itemId: z.string(),
    }),
    description: "Mark an in-app inbox item as read",
  },
  loadWebhookSubscriptions: {
    description: "Load outbound webhook subscriptions for this org",
  },
  nextWebhookSubscriptionsPage: { description: "Load the next webhook subscription page" },
  previousWebhookSubscriptionsPage: {
    description: "Return to the previous webhook subscription page",
  },
  reloadWebhookSubscriptions: { description: "Reload the current webhook subscription page" },
  loadWebhookOutboundDeliveries: {
    description: "Load outbound webhook delivery log for this org",
  },
  nextWebhookDeliveriesPage: { description: "Load the next outbound webhook delivery page" },
  previousWebhookDeliveriesPage: {
    description: "Return to the previous outbound webhook delivery page",
  },
  reloadWebhookOutboundDeliveries: {
    description: "Reload the current outbound webhook delivery page",
  },
  createWebhookSubscription: {
    params: z.object({
      url: z.string().min(1),
      eventTypes: z.array(z.string()),
      description: z.string().optional(),
    }),
    description: "Register an outbound webhook subscription and reload the list",
  },
  deleteWebhookSubscription: {
    params: z.object({ subscriptionId: z.string().min(1) }),
    description: "Delete an outbound webhook subscription and reload the list",
  },
  retryWebhookOutboundDelivery: {
    params: z.object({ deliveryId: z.string().min(1) }),
    description: "Retry a failed outbound webhook delivery",
  },
  saveIntegrationsComms: {
    params: z.object({
      emailProvider: commsProviderSchema,
      apiKey: z.string().optional(),
      fromEmail: z.string().email().optional(),
      fromName: z.string().optional(),
      mailgunDomain: z.string().trim().min(1).optional(),
    }),
    description: "Save email provider and optional BYOK API key to Vault",
  },
  sendCommsTestEmail: {
    params: commsTestEmailInputSchema,
    description:
      "Send a diagnostic email to an explicit recipient through the saved provider and record verification only when it is accepted",
  },
  loadIntegrationsOAuth: {
    description: "Load OAuth connection status (connectionId pointers only)",
  },
  startIntegrationsOAuthConnect: {
    params: z.object({
      integrationId: z
        .string()
        .trim()
        .min(1)
        .max(128)
        .regex(/^[a-zA-Z0-9_-]+$/),
    }),
    description: "Start OAuth connect flow for an external integration",
  },
  loadScopeAdmin: {
    description: "Load teams, tags and access bindings for this org",
  },
  changeScopePage: {
    params: z.object({
      list: z.enum(["collections", "teams", "bindings", "agentBindings"]),
      direction: z.enum(["next", "previous"]),
    }),
    description: "Move one scope list cursor page forward or back through saved cursor history",
  },
  loadAgentsAdmin: {
    description: "Load the registered agents and the ownership probe for this viewer",
  },
  registerAgent: {
    params: z.object({
      slug: z.string().min(1),
      label: z.string().min(1).optional(),
      agentType: z.string().min(1),
    }),
    description: "Register an agent with a required catalogue type",
  },
  deleteRegisteredAgent: {
    params: z.object({ agentId: z.string().min(1) }),
    description: "Delete a registered agent",
  },
  nextAgentTasksPage: { description: "Load the next agent task page" },
  previousAgentTasksPage: { description: "Return to the previous agent task page" },
  loadAgentRunHistory: {
    params: z.object({ status: agentTaskStatusSchema.optional() }),
    description: "Load the run history, optionally filtered to one task status",
  },
  nextAgentRegistryPage: { description: "Load the next registered agent page" },
  previousAgentRegistryPage: { description: "Return to the previous registered agent page" },
  // RFC §9 agent surfaces: server authority, run workspace, effect requests and grouped draft review.
  loadAgentLauncher: {
    description: "Load the dashboard Start card's authority and runnable site_builder agent",
  },
  loadAgentCreate: {
    params: z.object({ agentType: z.string().min(1).optional() }),
    description: "Load the composer's server authority and runnable agent for one catalogue type",
  },
  startAgentRun: {
    params: z.object({
      agentType: z.string().min(1).optional(),
      registeredAgentId: z.string().min(1),
      prompt: z.string().trim().min(1),
      mode: z.enum(["drafts", "review"]).optional(),
      pageAddress: agentPageAddressSchema.optional(),
      /** Structured per-run model choice (LLM RFC §6.4): top-level `{ providerId, modelId }`. */
      model: llmModelRefSchema.optional(),
      /** Explicit BYOK credential choice; platform credentials are routed, never named. */
      credentialId: z.string().min(1).optional(),
    }),
    description: "Start an orchestrate run as the current human actor",
  },
  loadAgentRunWorkspace: {
    params: z.object({ runId: z.string().min(1) }),
    description: "Load one run's task, grouped effect approval requests and grouped draft review",
  },
  decideAgentApprovalRequest: {
    params: z.object({
      taskId: z.string().min(1),
      requestId: z.string().min(1),
      decisions: z
        .array(
          z.object({
            itemId: z.string().min(1),
            decision: z.enum(["approved", "rejected"]),
            reason: z.string().max(1_000).nullable().optional(),
          }),
        )
        .min(1)
        .optional(),
      approveAll: z.literal(true).optional(),
      rejectAll: z.literal(true).optional(),
    }),
    description: "Decide guarded effect calls for one parked run as the current human reviewer",
  },
  loadAgentReviewQueue: {
    description: "Load the open review requests filtered by the viewer's review/apply gates",
  },
  nextAgentReviewQueuePage: {
    description: "Load the next cursor page of the viewer's open review requests",
  },
  previousAgentReviewQueuePage: {
    description: "Replay the previous cursor in the viewer's open review requests",
  },
  applyAgentRunDrafts: {
    params: z.object({
      runId: z.string().min(1),
      draftIds: z.array(z.string().min(1)).min(1),
    }),
    description: "Apply selected drafts of one run through the human draft apply route",
  },
  requestAgentRunReview: {
    params: z.object({
      runId: z.string().min(1),
      draftIds: z.array(z.string().min(1)).min(1).optional(),
      note: z.string().max(1_000).optional(),
    }),
    description: "Open or update the run's review request for eligible reviewers",
  },
  publishAgentPage: {
    params: z.object({ runId: z.string().min(1) }),
    description: "Publish an agent-built page: layout and content first, then create the route",
  },
  approveAgentDraft: {
    params: z.object({ draftId: z.string().min(1), runId: z.string().min(1).optional() }),
    description: "Approve a pending draft; apply stays a separate transition",
  },
  applyAgentDraft: {
    params: z.object({ draftId: z.string().min(1), runId: z.string().min(1).optional() }),
    description:
      "Apply an approved draft through the human write path (a drifted draft is refused)",
  },
  rejectAgentDraft: {
    params: z.object({
      draftId: z.string().min(1),
      runId: z.string().min(1).optional(),
      reason: z.string().trim().max(500).optional(),
    }),
    description: "Reject a pending draft and keep the rejection on its audit record",
  },
  requestAgentRunChanges: {
    params: z.object({
      runId: z.string().min(1),
      draftIds: z.array(z.string().min(1)).min(1),
      reason: z.string().trim().min(1).max(500),
    }),
    description: "Reject the selected open drafts with a note so the agent can revise them",
  },
  loadAgentPolicy: {
    description: "Load the stored per-agent-type action ceilings",
  },
  loadAgentRunControls: {
    description: "Load the tenant and agent stop-control state for the Agents workspace",
  },
  saveAgentPolicy: {
    params: z.object({
      agentType: z.string().min(1),
      /**
       * The override itself, never `null`. A `null` param is not a wire value here: the action dispatcher resolves it to
       * `undefined` (json-render `resolveAction`) and `JSON.stringify` then drops the key, so the settings route read the
       * clear as "nothing to change" and the override survived (DEF-L37-1). Removing an override is the separate
       * `clearAgentPolicy` command.
       */
      policy: z.object({
        actionsPerRun: z.number().int().positive().optional(),
      }),
    }),
    description:
      "Save one agent type's stored action-ceiling override through the tenant settings route",
  },
  clearAgentPolicy: {
    params: z.object({ agentType: z.string().min(1) }),
    description:
      "Remove one agent type's stored action-ceiling override (the `null` entry the settings merge deletes) so it falls back to the shipped default",
  },
  setAgentKillSwitch: {
    params: z.object({
      // The contract's own kill-switch scope and per-agent rule: a per-agent switch needs an agent id.
      scope: z.enum(["tenant", "agent"]),
      agentId: z.string().uuid().optional(),
      enabled: z.boolean(),
      reason: z.string().trim().max(500).optional(),
    }),
    description: "Enable or clear the tenant or a single agent's kill switch",
  },
  loadFormsAdmin: {
    description: "Load this org's forms (draft/published revision, slug)",
  },
  nextFormsPage: { description: "Load the next forms page" },
  previousFormsPage: { description: "Return to the previous forms page" },
  createFormAdmin: {
    params: z.object({
      title: z.string().trim().min(1).max(200),
    }),
    description: "Create a form draft from a title",
  },
  saveFormAdmin: {
    params: z.object({
      id: z.string().uuid(),
      title: z.string().trim().min(1).max(200),
      description: z.string().max(2000).nullable(),
      fields: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
      settings: z.record(z.string(), z.unknown()),
    }),
    description: "Save a form draft (fields + settings)",
  },
  publishFormAdmin: {
    // Optional draft fields: "Publish" from the editor saves first, so the operator never publishes a stale draft.
    params: z.object({
      id: z.string().uuid(),
      title: z.string().trim().min(1).max(200).optional(),
      description: z.string().max(2000).nullable().optional(),
      fields: z.array(z.record(z.string(), z.unknown())).min(1).max(100).optional(),
      settings: z.record(z.string(), z.unknown()).optional(),
    }),
    description: "Publish a form (saves the supplied draft first, then freezes a new revision)",
  },
  archiveFormAdmin: {
    params: z.object({ id: z.string().uuid() }),
    description: "Archive a form so it stops accepting submissions",
  },
  loadFormSubmissionsAdmin: {
    params: z.object({
      formId: z.string().uuid(),
      status: z.enum(["submitted", "partial", "spam", "deleted"]).optional(),
      q: z.string().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      tag: z.string().optional(),
      limit: z.number().int().positive().optional(),
    }),
    description: "Load submissions for one form",
  },
  nextFormSubmissionsPage: { description: "Load the next submissions page" },
  previousFormSubmissionsPage: { description: "Return to the previous submissions page" },
  deleteFormSubmissionAdmin: {
    params: z.object({
      formId: z.string().uuid(),
      submissionId: z.string().uuid(),
    }),
    description: "Soft delete one submission",
  },
  exportFormSubmissionsAdmin: {
    params: z.object({ formId: z.string().uuid() }),
    description: "Fetch a form's submissions as CSV",
  },
  loadFormShareAdmin: {
    params: z.object({ formId: z.string().uuid() }),
    description: "Load a published form's share entries, snippets and QR target",
  },
  loadFormExportPresetsAdmin: {
    params: z.object({ formId: z.string().uuid() }),
    description: "Load the export presets saved for one form",
  },
  saveFormExportPresetAdmin: {
    params: z.object({
      formId: z.string().uuid(),
      name: z.string().trim().min(1).max(80),
      columns: z.enum(["all", "contact"]).optional(),
      statuses: z.array(z.string().min(1).max(40)).max(10).optional(),
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional(),
      lastDays: z.number().int().positive().max(3650).optional(),
    }),
    description: "Save one export preset for a form (upsert by key)",
  },
  deleteFormExportPresetAdmin: {
    params: z.object({ formId: z.string().uuid(), key: z.string().min(1).max(48) }),
    description: "Delete one export preset from a form",
  },
  /**
   * The bulk bar's labels and settlement decision (L19, RFC-FORM-003 §6).
   *
   * The five actions the route accepts, with `tags` required by the two that apply labels and `force` reserved for a
   * delete — the same refinement `formSubmissionBulkInputSchema` runs, kept in step here because the catalogue is what
   * a spec author reads.
   */
  bulkFormSubmissionsAdmin: {
    params: z
      .object({
        formId: z.string().uuid(),
        action: z.enum(["spam", "archive", "delete", "tag", "untag"]),
        ids: z.array(z.string().uuid()).min(1).max(BULK_SUBMISSION_MAX).optional(),
        tags: z
          .array(z.string().min(1).max(SUBMISSION_TAG_MAX_LENGTH))
          .min(1)
          .max(SUBMISSION_TAGS_MAX)
          .optional(),
        force: z.boolean().optional(),
        filter: z
          .object({
            status: z.string().max(40).optional(),
            q: z.string().max(600).optional(),
            tag: z.string().max(SUBMISSION_TAG_MAX_LENGTH).optional(),
            from: z.string().optional(),
            to: z.string().optional(),
          })
          .optional(),
      })
      // The refinement the route runs (`formSubmissionBulkInputSchema`), not just a comment claiming it: a tag on a
      // lifecycle action, or a force on anything but a delete, is refused here too. The bounds come from the contract,
      // so the catalogue cannot advertise a limit the route does not have.
      .superRefine((input, context) => {
        const tagging = input.action === "tag" || input.action === "untag";
        if (tagging && (input.tags === undefined || input.tags.length === 0)) {
          context.addIssue({
            code: "custom",
            path: ["tags"],
            message: `'${input.action}' needs at least one tag`,
          });
        }
        if (!tagging && input.tags !== undefined) {
          context.addIssue({
            code: "custom",
            path: ["tags"],
            message: "tags only apply to 'tag' and 'untag'",
          });
        }
        if (input.force === true && input.action !== "delete") {
          context.addIssue({
            code: "custom",
            path: ["force"],
            message: "force only applies to 'delete'",
          });
        }
      }),
    description: "Apply one bulk action to selected submissions (or the active filter)",
  },
  loadFormStorageUsageAdmin: {
    description: "Load the tenant's stored bytes, cap and file count",
  },
  saveFormRetentionAdmin: {
    params: z.object({
      formId: z.string().uuid(),
      days: z.number().int().min(1).max(3650).nullable(),
      filter: z
        .object({
          status: z.string().max(40).optional(),
          q: z.string().max(600).optional(),
          tag: z.string().max(40).optional(),
          from: z.string().optional(),
          to: z.string().optional(),
        })
        .optional(),
    }),
    description: "Save one form's retention window (publish to apply it)",
  },
  /**
   * The password gate (L19, RFC-FORM-003 §5.3). The plaintext crosses once, over an authenticated admin request, and
   * the server hashes it; `null` removes the gate. Nothing on this path ever returns the stored hash.
   */
  saveFormPasswordAdmin: {
    params: z.object({
      formId: z.string().uuid(),
      password: z.string().min(FORM_PASSWORD_MIN_LENGTH).max(FORM_PASSWORD_MAX_LENGTH).nullable(),
    }),
    description: "Set or clear a form's password gate (hashed server-side; null removes it)",
  },
  /**
   * RFC-FORM-004 A3. The `base` draft is carried as `z.unknown()` on purpose, like the logic sections in the
   * forms write route: its grammar is `generateFormRequestSchema` in `@noname/contracts/ai`, which the
   * generate action sends and the server parses — spelling it again here would be a second grammar.
   */
  generateFormDraftAdmin: {
    params: z.object({
      prompt: z.string().trim().min(1).max(4000),
      context: formGenerationContextSchema.optional(),
      base: z.unknown().optional(),
      /** Regeneration only: it is what the generation records the stored row's digest against. */
      formId: z.string().uuid().optional(),
    }),
    description:
      "Ask the model for a form proposal (a definition, or a patch when `base` is given)",
  },
  applyGeneratedFormAdmin: {
    params: z.object({ definition: generatedFormDefinitionSchema }),
    description: "Apply a definition proposal or a starter template as a new draft",
  },
  applyGeneratedPatchAdmin: {
    params: z.object({
      formId: z.string().uuid(),
      base: formDefinitionSchema,
      patch: formPatchSchema,
      /** The stored draft's digest at generation time; the apply re-reads the row and compares. */
      baseline: z.string().nullable().optional(),
    }),
    description: "Apply a regeneration to the draft it was derived from and save it",
  },
  loadWorkflowsAdmin: {
    description: "Load workflow capabilities, the workflow list and the audience list",
  },
  nextWorkflowsPage: { description: "Load the next workflow list page" },
  previousWorkflowsPage: { description: "Return to the previous workflow list page" },
  refreshWorkflows: {
    description: "Reload the workflow list",
  },
  loadWorkflowCurrent: {
    params: z.object({ workflowId: z.string().min(1) }),
    description: "Load one workflow (by id) for its editor page, plus the capability manifest",
  },
  validateWorkflowDraft: {
    params: z.object({
      document: z.record(z.string(), z.unknown()),
      revision: z.number().int().nonnegative(),
    }),
    description: "Ask the server's publish gate about a draft, tagged with the revision it judged",
  },
  createWorkflow: {
    params: z.object({ document: z.record(z.string(), z.unknown()) }),
    description: "Create a workflow with its first working draft under a new id",
  },
  saveWorkflowDraft: {
    params: z.object({
      workflowId: z.string().min(1),
      document: z.record(z.string(), z.unknown()),
    }),
    description: "Save the one working draft in place (S1: no version is allocated)",
  },
  publishWorkflow: {
    params: z.object({ workflowId: z.string().min(1) }),
    description: "Publish the working draft: freeze the next numbered version and make it live",
  },
  retireWorkflowVersion: {
    params: z.object({ workflowId: z.string().min(1), versionId: z.string().min(1) }),
    description: "Retire one published version of a workflow",
  },
  startWorkflowRun: {
    params: z.object({
      workflowId: z.string().min(1),
      to: z.string().min(1),
      userId: z.string().optional(),
    }),
    description: "Start the newest published version of a workflow, by id",
  },
  loadWorkflowRuns: {
    params: z
      .object({
        workflowId: z.string().optional(),
        status: z.string().optional(),
        limit: z.number().int().positive().optional(),
        cursor: z.string().min(1).max(2048).nullable().optional(),
      })
      .optional(),
    description: "Load the workflow run list",
  },
  loadWorkflowRun: {
    params: z.object({ id: z.string().min(1) }),
    description: "Load one workflow run with its events and facts",
  },
  resumeWorkflowRun: {
    params: z.object({ id: z.string().min(1) }),
    description: "Resume a parked workflow run now",
  },
  cancelWorkflowRun: {
    params: z.object({ id: z.string().min(1) }),
    description: "Cancel a pending, running or parked workflow run",
  },
  generateWorkflowProposal: {
    params: z.object({
      prompt: z.string().min(1),
      base: z.record(z.string(), z.unknown()).optional(),
    }),
    description:
      "Ask the server for a validated workflow-document proposal; never saves a workflow",
  },
  loadPlatformAdminRoutes: {
    params: adminRouteListQuerySchema.omit({ limit: true, cursor: true }).optional(),
    description:
      "Load the platform admin route list from the first page (or reload without params)",
  },
  nextPlatformAdminRoutesPage: {
    description: "Load the next platform admin route list page",
  },
  previousPlatformAdminRoutesPage: {
    description: "Return to the previous platform admin route list page",
  },
  loadPlatformAdminPanels: {
    params: adminPanelListQuerySchema.omit({ limit: true, cursor: true }).optional(),
    description:
      "Load the platform admin panel list from the first page (or reload without params)",
  },
  loadPlatformAdminPanelReference: {
    params: z.object({ id: z.string().uuid() }),
    description: "Load one admin panel for route surface/capability compatibility in the editor",
  },
  nextPlatformAdminPanelsPage: {
    description: "Load the next platform admin panel list page",
  },
  previousPlatformAdminPanelsPage: {
    description: "Return to the previous platform admin panel list page",
  },
  createPlatformAdminRoute: {
    params: adminRouteDraftSchema,
    description: "Create a platform admin route draft",
  },
  savePlatformAdminRoute: {
    params: z.strictObject({
      id: z.string().uuid(),
      ...adminRouteSaveSchema.shape,
    }),
    description: "Save a platform admin route draft at its expected revision",
  },
  publishPlatformAdminRoute: {
    params: z.strictObject({
      id: z.string().uuid(),
      ...adminRevisionCommandSchema.shape,
    }),
    description: "Publish a platform admin route draft at its expected revision",
  },
  archivePlatformAdminRoute: {
    params: z.strictObject({
      id: z.string().uuid(),
      ...adminRevisionCommandSchema.shape,
    }),
    description: "Archive a platform admin route at its expected revision",
  },
  createPlatformAdminPanel: {
    params: adminPanelDraftSchema,
    description: "Create a platform admin panel draft",
  },
  savePlatformAdminPanel: {
    params: z.strictObject({
      id: z.string().uuid(),
      ...adminPanelSaveSchema.shape,
    }),
    description: "Save a platform admin panel draft at its expected revision",
  },
  publishPlatformAdminPanel: {
    params: z.strictObject({
      id: z.string().uuid(),
      ...adminRevisionCommandSchema.shape,
    }),
    description: "Publish a platform admin panel draft at its expected revision",
  },
  archivePlatformAdminPanel: {
    params: z.strictObject({
      id: z.string().uuid(),
      ...adminRevisionCommandSchema.shape,
    }),
    description: "Archive a platform admin panel at its expected revision",
  },
  loadPlatformAdminVersions: {
    params: z.object({
      kind: z.enum(["route", "panel"]),
      id: z.string().uuid(),
    }),
    description: "Load the published versions of one platform admin route or panel",
  },
  nextPlatformAdminVersionsPage: {
    description: "Load the next platform admin version page",
  },
  previousPlatformAdminVersionsPage: {
    description: "Return to the previous platform admin version page",
  },
  selectPlatformAdminRoute: {
    params: adminRouteDtoSchema,
    description: "Select a platform admin route for editing",
  },
  selectPlatformAdminPanel: {
    params: adminPanelDtoSchema,
    description: "Select a platform admin panel for editing",
  },
  clearPlatformAdminSelection: {
    description: "Close the platform admin route/panel editor",
  },
};
