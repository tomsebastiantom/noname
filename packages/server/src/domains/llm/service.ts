import {
  type CursorPage,
  LLM_API_KEY_MAX_LENGTH,
  LLM_API_KEY_MIN_LENGTH,
  LLM_CREDENTIAL_LABEL_MAX_LENGTH,
  LLM_MODEL_IMPORT_MAX,
  type LlmCredentialCreateInput,
  type LlmCredentialDto,
  type LlmCredentialRotateInput,
  type LlmCredentialTestInput,
  type LlmCredentialUpdateInput,
  type LlmModelAvailabilityInput,
  type LlmModelCreateInput,
  type LlmModelDto,
  type LlmModelRef,
  type LlmModelRefreshAttempt,
  type LlmOrgMemberPolicyDto,
  type LlmOrgMemberPolicyInput,
  type LlmOrgPolicyDto,
  type LlmOrgPolicyInput,
  type LlmPlatformCredentialSetup,
  type LlmPlatformCredentialSetupInput,
  type LlmPlatformOrgPolicyDto,
  type LlmPlatformOrgPolicyInput,
  type LlmPlatformPolicyDto,
  type LlmPlatformPolicyInput,
  type LlmPlatformProviderSetup,
  type LlmPlatformProviderSetupCredentialInput,
  type LlmPlatformProviderSetupInput,
  type LlmPlatformProviderSetupPreview,
  type LlmPlatformProviderSetupPreviewInput,
  type LlmPlatformSetupModelInput,
  type LlmProviderCreateInput,
  type LlmProviderDto,
  type LlmProviderKind,
  type LlmProviderModelImportInput,
  type LlmProviderModelPreviewInput,
  type LlmProviderTestResult,
  type LlmProviderUpdateInput,
  type LlmScope,
  type LlmScopedPolicy,
  type LlmUsageRowDto,
  type LlmUsageSummaryDto,
} from "@noname/contracts";
import type { CursorCodec } from "../../kernel/http/pagination";
import { noteSwallowed } from "../../platform/swallowed";
import {
  credentialStateError,
  EMPTY_PLATFORM_POLICY,
  emptyOrgPolicy,
  isPlatformCredentialRecord,
  isTenantCredentialRecord,
  type LlmCredentialRecord,
  type LlmModelRecord,
  type LlmProviderRecord,
  last4Of,
  type OrgMemberPolicyRecord,
  type OrgPolicyRecord,
  PLATFORM_POLICY_ID,
  type PlatformOrgPolicyRecord,
  type PlatformPolicyRecord,
  parseOptionalDate,
  toCredentialDto,
  toModelDto,
  toOrgMemberPolicyDto,
  toOrgPolicyDto,
  toPlatformOrgPolicyDto,
  toPlatformPolicyDto,
  toProviderDto,
  transitionCredentialStatus,
} from "./entity";
import { isLlmError, llmError } from "./errors";
import {
  assertLimitAdmission,
  evaluateLimitAdmission,
  type LlmLimitAdmission,
  type LlmMonthlyUsage,
  type LlmPathLimits,
  withLimits,
} from "./limits";
import { type LlmEffectivePolicy, resolveEffectivePolicy } from "./policy";
import type {
  LlmProviderEndpointPort,
  LlmProviderSetupResult,
  LlmStoragePort,
  LlmVaultPort,
  OrgMemberPolicyWrite,
  OrgPolicyWrite,
  PlatformOrgPolicyWrite,
  PlatformPolicyWrite,
  ProviderCredentialVerification,
  ProviderModelListing,
} from "./ports";
import { assertProviderBaseUrlAllowed, normalizeProviderBaseUrl } from "./provider-url";
import {
  resolveProviderVerificationProfile,
  validateProviderCapabilities,
} from "./provider-verification";
import type { LlmModelRefreshApplyResult, LlmModelRefreshQueuePort } from "./refresh-attempt";
import {
  type LlmAttemptAdmissionInput,
  type LlmRunSelection,
  type LlmRunSelectionInput,
  type LlmScopeInput,
  type LlmSelectionService,
  loadPolicyContext,
} from "./selection";
import { mergeSetupModelRows, type SetupModelSelection } from "./setup-models";
import type { LlmCredentialSetupResult } from "./storage-types";
import {
  type LlmUsageCursorPosition,
  type LlmUsageListInput,
  listUsagePage as listUsagePageRows,
  listUsage as listUsageRows,
  recordUsage as recordUsageRow,
  summarizeUsage,
  usagePeriodOf,
} from "./usage";
import {
  assertOrgCredentialCreateGovernance,
  mergeLimits,
  mergeLimitsMap,
  mergeNullable,
  mergeParsedDate,
  mergeScopedMap,
  mergeStringRecord,
  normalizeLimitsInput,
  normalizeScopedMap,
  validateDefaultModelForPolicy,
} from "./validation";
import { credentialVaultPath, DEFAULT_VAULT_PATH_PREFIX } from "./vault-paths";

/**
 * The LLM domain service: provider/credential/model CRUD with org/platform scope, status transitions,
 * the server-side endpoint test + list-models client, allowlist/default setters, policy CRUD,
 * effective policy/eligibility, selection and usage (RFC sections 5-10).
 *
 * Security rules enforced here, not by the HTTP layer:
 * - a secret goes only into Vault; the DB row stores `last4` and a Vault reference, and every DTO
 *   returned here is redacted (label/provider/last4/status/governance only);
 * - `createCredential` writes Vault before the row and rolls the secret back if the row fails;
 * - rotation writes a new version at the same path before updating `last4`;
 * - revocation marks the row revoked first (fail-closed at resolution) and then retires the Vault
 *   value best-effort so a Vault outage cannot leave a usable key active;
 * - revoked/disabled/expired credentials never resolve for a run.
 */

export interface LlmServiceDeps {
  storage: LlmStoragePort;
  vault: LlmVaultPort;
  /** Provider endpoint port (list-models / test); the concrete transport client is an adapter. */
  endpoint: LlmProviderEndpointPort;
  /** Durable refresh queue (worker-backed); absent means refresh cannot be requested. */
  refreshQueue?: LlmModelRefreshQueuePort;
  /** Wired by `createLlmDomain`; the service delegates default/eligibility/selection here. */
  selection?: LlmSelectionService;
  /** Defaults to the Vault path prefix (`noname`); tests may pass a different prefix. */
  vaultPathPrefix?: string;
  now?: () => Date;
  randomId?: () => string;
}

export interface ScopeRef {
  scope: LlmScope;
  orgId: string | null;
}

interface Catalog {
  providers: Map<string, LlmProviderRecord>;
  models: Map<string, LlmModelRecord>;
}

function modelKey(ref: LlmModelRef): string {
  return `${ref.providerId}\u0000${ref.modelId}`;
}

function assertScopeOrg(ref: ScopeRef): void {
  if (ref.scope === "platform" && ref.orgId !== null) {
    throw llmError("LLM_CREDENTIAL_INVALID", "Platform scope must not name an org", {
      field: "orgId",
    });
  }
  if (ref.scope === "org" && !ref.orgId) {
    throw llmError("LLM_CREDENTIAL_INVALID", "Org scope requires an orgId", { field: "orgId" });
  }
}

export function createLlmService(deps: LlmServiceDeps) {
  const { storage, vault, endpoint } = deps;
  const refreshQueue = deps.refreshQueue;
  const now = deps.now ?? (() => new Date());
  const randomId = deps.randomId ?? (() => crypto.randomUUID());
  const pathPrefix = deps.vaultPathPrefix ?? DEFAULT_VAULT_PATH_PREFIX;

  // -------------------------------------------------------------------------
  // Lookups / scope helpers
  // -------------------------------------------------------------------------

  async function visibleProviders(ref: ScopeRef): Promise<LlmProviderRecord[]> {
    assertScopeOrg(ref);
    const platform = await storage.listProviders({ scope: "platform" });
    if (ref.scope === "platform") return platform;
    // Disabled platform providers are not offered to tenants (routing already skips them). Org-owned
    // providers stay visible so the org can manage/re-enable them.
    const activePlatform = platform.filter((provider) => provider.status === "active");
    const org = await storage.listProviders({ scope: "org", orgId: ref.orgId });
    return [...activePlatform, ...org];
  }

  async function loadCatalog(ref: ScopeRef): Promise<Catalog> {
    const providers = await visibleProviders(ref);
    const providerIds = providers.map((provider) => provider.id);
    const models = providerIds.length > 0 ? await storage.listModels({ providerIds }) : [];
    return {
      providers: new Map(providers.map((provider) => [provider.id, provider])),
      models: new Map(
        models.map((model) => [
          modelKey({ providerId: model.providerId, modelId: model.modelId }),
          model,
        ]),
      ),
    };
  }

  function requireProviderVisible(
    catalog: Catalog,
    providerId: string,
    ref: ScopeRef,
  ): LlmProviderRecord {
    const provider = catalog.providers.get(providerId);
    if (!provider) {
      throw llmError("LLM_PROVIDER_NOT_FOUND", "The LLM provider was not found", { providerId });
    }
    if (ref.scope === "platform" && provider.scope !== "platform") {
      throw llmError("LLM_PROVIDER_NOT_FOUND", "The LLM provider was not found", { providerId });
    }
    return provider;
  }

  /**
   * Catalogue ownership: only the owner may mutate a provider's model rows. Platform scope owns
   * platform providers; an org may mutate only its own org-scoped provider. A tenant BYOK credential
   * on a platform provider READS the platform catalogue (and may test its key against the endpoint),
   * but cannot refresh models / add manual models / toggle availability on shared rows — those rows
   * are keyed by providerId alone and affect every org.
   */
  function requireProviderOwnedForCatalogue(
    catalog: Catalog,
    providerId: string,
    ref: ScopeRef,
  ): LlmProviderRecord {
    const provider = requireProviderVisible(catalog, providerId, ref);
    if (ref.scope === "platform") {
      if (provider.scope !== "platform") {
        throw llmError("LLM_PROVIDER_NOT_FOUND", "The LLM provider was not found", { providerId });
      }
      return provider;
    }
    if (provider.scope !== "org" || provider.orgId !== ref.orgId) {
      throw llmError(
        "LLM_PROVIDER_NOT_FOUND",
        "The provider's model catalogue is not owned by this organization",
        { providerId, reason: "not_org_owned" },
      );
    }
    return provider;
  }

  async function requireProviderInScope(
    providerId: string,
    ref: ScopeRef,
  ): Promise<LlmProviderRecord> {
    assertScopeOrg(ref);
    const provider = await storage.getProvider(providerId);
    if (!provider) {
      throw llmError("LLM_PROVIDER_NOT_FOUND", "The LLM provider was not found", { providerId });
    }
    if (provider.scope !== ref.scope || (ref.scope === "org" && provider.orgId !== ref.orgId)) {
      throw llmError("LLM_PROVIDER_NOT_FOUND", "The LLM provider was not found", { providerId });
    }
    return provider;
  }

  async function requireCredentialInScope(
    credentialId: string,
    ref: ScopeRef,
  ): Promise<LlmCredentialRecord> {
    assertScopeOrg(ref);
    const credential = await storage.getCredential(credentialId);
    // Canonical scope/funding invariant (round 2 P2-I): platform rows are scope platform + orgId null
    // + funding platform; org rows are scope org + that org + funding tenant. A legacy mixed row is
    // neither readable nor mutable through any scope.
    const inScope = credential
      ? ref.scope === "platform"
        ? isPlatformCredentialRecord(credential)
        : isTenantCredentialRecord(credential, ref.orgId ?? "")
      : false;
    if (!credential || !inScope) {
      throw llmError("LLM_CREDENTIAL_NOT_FOUND", "The LLM credential was not found", {
        credentialId,
      });
    }
    return credential;
  }

  function credentialDto(credential: LlmCredentialRecord, catalog: Catalog): LlmCredentialDto {
    const provider = catalog.providers.get(credential.providerId);
    return toCredentialDto(credential, {
      name: provider?.name ?? credential.providerId,
      kind: provider?.kind ?? "openai_compatible",
    });
  }

  function assertModelAvailable(catalog: Catalog, ref: LlmModelRef, field: string): void {
    const row = catalog.models.get(modelKey(ref));
    if (!row) {
      throw llmError(
        "LLM_MODEL_NOT_FOUND",
        `Model ${ref.modelId} was not found for this provider`,
        {
          field,
          model: ref,
        },
      );
    }
    if (!row.available) {
      throw llmError("LLM_MODEL_NOT_ALLOWED", `Model ${ref.modelId} is not available`, {
        field,
        model: ref,
      });
    }
  }

  function assertModelInList(
    list: readonly LlmModelRef[] | null,
    ref: LlmModelRef,
    field: string,
  ): void {
    if (list === null) return;
    if (
      !list.some((entry) => entry.providerId === ref.providerId && entry.modelId === ref.modelId)
    ) {
      throw llmError(
        "LLM_MODEL_NOT_ALLOWED",
        `Model ${ref.modelId} is not inside the allowlist being configured`,
        { field, model: ref },
      );
    }
  }

  async function assertOrgCredentialForOrg(
    credentialId: string,
    orgId: string,
    field: string,
  ): Promise<LlmCredentialRecord> {
    const credential = await storage.getCredential(credentialId);
    if (
      credential?.scope !== "org" ||
      credential.orgId !== orgId ||
      credential.funding !== "tenant"
    ) {
      throw llmError(
        "LLM_CREDENTIAL_NOT_FOUND",
        "The referenced organization credential was not found",
        {
          field,
          credentialId,
        },
      );
    }
    return credential;
  }

  function validateScopedPolicies(
    scopes: Record<string, LlmScopedPolicy>,
    catalog: Catalog,
    field: string,
  ): Record<string, LlmScopedPolicy> {
    const normalized = normalizeScopedMap(scopes);
    for (const [key, scope] of Object.entries(normalized)) {
      for (const ref of scope.allowedModels ?? []) {
        assertModelAvailable(catalog, ref, `${field}.${key}.allowedModels`);
      }
      if (scope.defaultModel) {
        assertModelAvailable(catalog, scope.defaultModel, `${field}.${key}.defaultModel`);
        if (scope.allowedModels) {
          assertModelInList(
            scope.allowedModels,
            scope.defaultModel,
            `${field}.${key}.defaultModel`,
          );
        }
      }
    }
    return normalized;
  }

  function assertDefaultInEffectiveSet(
    policy: LlmEffectivePolicy,
    model: LlmModelRef,
    source: string,
  ): void {
    validateDefaultModelForPolicy(policy, model, source);
  }

  async function contextWith(
    orgId: string,
    userId: string | null,
    override: {
      platformPolicy?: PlatformPolicyRecord;
      platformOrgPolicy?: PlatformOrgPolicyRecord;
      orgPolicy?: OrgPolicyRecord;
      memberPolicy?: OrgMemberPolicyRecord;
    },
  ): Promise<Awaited<ReturnType<typeof loadPolicyContext>>> {
    const base = await loadPolicyContext(storage, {
      orgId,
      ...(userId ? { userId } : {}),
      now: now(),
    });
    return {
      ...base,
      platformPolicy: override.platformPolicy ?? base.platformPolicy,
      platformOrgPolicy:
        override.platformOrgPolicy !== undefined
          ? override.platformOrgPolicy
          : base.platformOrgPolicy,
      orgPolicy: override.orgPolicy ?? base.orgPolicy,
      memberPolicy: override.memberPolicy !== undefined ? override.memberPolicy : base.memberPolicy,
    };
  }

  // -------------------------------------------------------------------------
  // Providers
  // -------------------------------------------------------------------------

  async function assertProviderNameAvailable(
    scope: LlmScope,
    orgId: string | null,
    name: string,
    excludeId?: string,
  ): Promise<void> {
    const siblings = await storage.listProviders(
      scope === "platform" ? { scope: "platform" } : { scope: "org", orgId },
    );
    const normalized = name.trim().toLowerCase();
    if (
      siblings.some(
        (provider) =>
          provider.id !== excludeId && provider.name.trim().toLowerCase() === normalized,
      )
    ) {
      throw llmError("LLM_PROVIDER_CONFLICT", "A provider with this name already exists", {
        field: "name",
      });
    }
  }

  function newProviderRecord(input: {
    id: string;
    scope: LlmScope;
    orgId: string | null;
    body: LlmProviderCreateInput;
    baseUrl: string | null;
    actorId: string | null;
    at: Date;
  }): LlmProviderRecord {
    return {
      id: input.id,
      scope: input.scope,
      orgId: input.orgId,
      name: input.body.name.trim(),
      kind: input.body.kind,
      baseUrl: input.baseUrl,
      status: "active",
      capabilities: validateProviderCapabilities(input.body.capabilities ?? {}),
      createdBy: input.actorId,
      createdAt: input.at,
      updatedAt: input.at,
    };
  }

  function listingModelDtos(listing: ProviderModelListing): Array<{
    modelId: string;
    displayName: string | null;
  }> {
    return listing.models.map((entry) => ({
      modelId: entry.modelId,
      displayName: entry.displayName ?? null,
    }));
  }

  /** Shared setup credential validation: the guided commands enforce the same bounds as createCredential. */
  function parseSetupCredential(
    credentialInput: LlmPlatformProviderSetupCredentialInput,
    at: Date,
  ): { label: string; apiKey: string; expiresAt: Date | null } {
    const label = credentialInput.label.trim();
    if (label.length === 0 || label.length > LLM_CREDENTIAL_LABEL_MAX_LENGTH) {
      throw llmError("LLM_CREDENTIAL_INVALID", "The credential label is invalid", {
        field: "label",
      });
    }
    const apiKey = credentialInput.apiKey.trim();
    if (apiKey.length < LLM_API_KEY_MIN_LENGTH || apiKey.length > LLM_API_KEY_MAX_LENGTH) {
      throw llmError(
        "LLM_CREDENTIAL_INVALID",
        `apiKey must be ${LLM_API_KEY_MIN_LENGTH}-${LLM_API_KEY_MAX_LENGTH} characters`,
        { field: "apiKey" },
      );
    }
    const expiresAt = parseOptionalDate(credentialInput.expiresAt, "expiresAt") ?? null;
    if (expiresAt && expiresAt.getTime() <= at.getTime()) {
      throw llmError("LLM_CREDENTIAL_INVALID", "expiresAt must be in the future", {
        field: "expiresAt",
      });
    }
    return { label, apiKey, expiresAt };
  }

  /** Shared setup model selection validation: bounded, unique by modelId and fetched/manual sourced. */
  function selectSetupModels(models: readonly LlmPlatformSetupModelInput[]): SetupModelSelection[] {
    if (models.length === 0 || models.length > LLM_MODEL_IMPORT_MAX) {
      throw llmError("LLM_INVALID_SELECTION", `A setup selects 1-${LLM_MODEL_IMPORT_MAX} models`, {
        field: "models",
      });
    }
    const seenModelIds = new Set<string>();
    return models.map((entry) => {
      const modelId = entry.modelId.trim();
      if (modelId.length === 0 || modelId.length > 200) {
        throw llmError("LLM_INVALID_SELECTION", "Each selected model needs a valid modelId", {
          field: "models",
        });
      }
      if (seenModelIds.has(modelId)) {
        throw llmError("LLM_INVALID_SELECTION", "Each selected model must be unique", {
          field: "models",
          modelId,
        });
      }
      seenModelIds.add(modelId);
      const displayName = entry.displayName ?? null;
      if (displayName !== null && (displayName.trim().length === 0 || displayName.length > 200)) {
        throw llmError("LLM_INVALID_SELECTION", "A selected model displayName is invalid", {
          field: "models",
          modelId,
        });
      }
      const source = entry.source;
      if (source !== "fetched" && source !== "manual") {
        throw llmError("LLM_INVALID_SELECTION", "A selected model source is invalid", {
          field: "models",
          modelId,
        });
      }
      return { modelId, displayName, source };
    });
  }

  function expandSetupCredentialRefs(
    providerId: string,
    credentialInput: LlmPlatformProviderSetupCredentialInput,
  ): { allowlist: LlmModelRef[] | null; defaultModel: LlmModelRef | null } {
    const allowlist =
      credentialInput.modelAllowlist === null
        ? null
        : credentialInput.modelAllowlist.map((entry) => ({
            providerId,
            modelId: entry.modelId.trim(),
          }));
    const defaultModel =
      credentialInput.defaultModel === null
        ? null
        : { providerId, modelId: credentialInput.defaultModel.modelId.trim() };
    return { allowlist, defaultModel };
  }

  /** Shared platform-setup credential row builder (both guided setup commands). */
  function setupCredentialRecord(input: {
    credentialId: string;
    providerId: string;
    label: string;
    apiKey: string;
    expiresAt: Date | null;
    credential: LlmPlatformProviderSetupCredentialInput;
    allowlist: LlmModelRef[] | null;
    defaultModel: LlmModelRef | null;
    actorId: string | null;
    at: Date;
  }): LlmCredentialRecord {
    return {
      id: input.credentialId,
      providerId: input.providerId,
      scope: "platform",
      orgId: null,
      label: input.label,
      vaultPath: credentialVaultPath({
        prefix: pathPrefix,
        scope: "platform",
        orgId: null,
        credentialId: input.credentialId,
      }),
      vaultKey: "apiKey",
      funding: "platform",
      status: "active",
      expiresAt: input.expiresAt,
      modelAllowlist: input.allowlist,
      defaultModel: input.defaultModel,
      limits: normalizeLimitsInput(input.credential.limits),
      governance: {},
      last4: last4Of(input.apiKey),
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: input.at,
      updatedAt: input.at,
    };
  }

  /**
   * Write the setup secret before the storage commit and retire it if that commit fails. Only the
   * commit is inside the try, so a post-commit DTO-mapping failure never retires a secret for rows
   * that exist; a Vault put failure never reaches storage.
   */
  async function persistSetupCredential<T>(input: {
    credential: LlmCredentialRecord;
    apiKey: string;
    commit: () => Promise<T>;
  }): Promise<T> {
    await vault.put(input.credential.vaultPath, { apiKey: input.apiKey });
    try {
      return await input.commit();
    } catch (cause) {
      try {
        await vault.retire(input.credential.vaultPath);
      } catch (retireCause) {
        noteSwallowed("llm.service#setup-credential-vault-rollback", retireCause);
      }
      throw cause;
    }
  }

  async function listProviders(ref: ScopeRef): Promise<LlmProviderDto[]> {
    const providers = await visibleProviders(ref);
    return providers
      .map(toProviderDto)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async function createProvider(input: {
    scope: LlmScope;
    orgId: string | null;
    body: LlmProviderCreateInput;
    actorId: string | null;
  }): Promise<LlmProviderDto> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    assertScopeOrg(ref);
    const baseUrl = normalizeProviderBaseUrl(
      input.body.kind,
      input.body.baseUrl ?? null,
      input.scope,
    );
    await assertProviderNameAvailable(input.scope, input.orgId, input.body.name);
    const at = now();
    const record = newProviderRecord({
      id: randomId(),
      scope: input.scope,
      orgId: input.orgId,
      body: input.body,
      baseUrl,
      actorId: input.actorId,
      at,
    });
    await storage.insertProvider(record);
    return toProviderDto(record);
  }

  async function updateProvider(input: {
    providerId: string;
    scope: LlmScope;
    orgId: string | null;
    body: LlmProviderUpdateInput;
    actorId: string | null;
  }): Promise<LlmProviderDto> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const provider = await requireProviderInScope(input.providerId, ref);
    const kind: LlmProviderKind = input.body.kind ?? provider.kind;
    const baseUrl =
      input.body.kind !== undefined || input.body.baseUrl !== undefined
        ? normalizeProviderBaseUrl(
            kind,
            input.body.baseUrl !== undefined ? input.body.baseUrl : provider.baseUrl,
            provider.scope,
          )
        : provider.baseUrl;
    if (input.body.name !== undefined) {
      await assertProviderNameAvailable(
        provider.scope,
        provider.orgId,
        input.body.name,
        provider.id,
      );
    }
    const updated = await storage.updateProvider(
      provider.id,
      {
        ...(input.body.name !== undefined ? { name: input.body.name.trim() } : {}),
        ...(input.body.kind !== undefined ? { kind } : {}),
        ...(input.body.baseUrl !== undefined || input.body.kind !== undefined ? { baseUrl } : {}),
        ...(input.body.status !== undefined ? { status: input.body.status } : {}),
        ...(input.body.capabilities !== undefined
          ? { capabilities: validateProviderCapabilities(input.body.capabilities) }
          : {}),
      },
      now(),
    );
    if (!updated) {
      throw llmError("LLM_PROVIDER_NOT_FOUND", "The LLM provider was not found", {
        providerId: input.providerId,
      });
    }
    return toProviderDto(updated);
  }

  // -------------------------------------------------------------------------
  // Guided platform provider setup (L116)
  // -------------------------------------------------------------------------

  /**
   * A draft provider record for preview only: validated exactly like a platform provider create
   * (base URL/SSRF posture + capabilities) but never written to storage. The synthetic id is used
   * only in typed endpoint errors; it is not a real provider reference.
   */
  function draftPlatformProvider(input: LlmProviderCreateInput): LlmProviderRecord {
    const at = now();
    return newProviderRecord({
      id: "draft-provider",
      scope: "platform",
      orgId: null,
      body: input,
      baseUrl: normalizeProviderBaseUrl(input.kind, input.baseUrl ?? null, "platform"),
      actorId: null,
      at,
    });
  }

  /**
   * Preview the models a draft provider/key (or an existing platform provider with a new key)
   * lists. This is a read-only domain operation: no Vault write, no provider/credential/model row,
   * and the key never appears in the response. The endpoint client re-validates the base URL and
   * uses the same verification profile as the provider test/create path.
   */
  async function previewPlatformProviderSetup(input: {
    body: LlmPlatformProviderSetupPreviewInput;
  }): Promise<LlmPlatformProviderSetupPreview> {
    const body = input.body;
    const provider =
      "provider" in body
        ? draftPlatformProvider(body.provider)
        : await requireProviderInScope(body.providerId, { scope: "platform", orgId: null });
    const listing = await endpoint.listModels(endpointInputFor(provider, body.apiKey.trim()));
    return {
      ok: true,
      credentialVerified: listing.credentialVerified,
      verificationMethod: listing.verificationMethod,
      // Platform scope is the only preview caller: the operator may see the endpoint they own.
      baseUrl: provider.baseUrl,
      latencyMs: listing.latencyMs,
      models: listingModelDtos(listing),
    };
  }

  /**
   * Commit one guided platform provider setup: provider + its first platform credential + the
   * selected fetched model rows. Validation (provider name/base URL/capabilities, credential key
   * bounds/expiry, model allowlist/default against the selected catalogue) happens before any
   * secret is written. Order: verify draft key → Vault put → one storage transaction. A failed
   * transaction retires the Vault secret; a Vault failure never reaches storage.
   */
  async function createPlatformProviderSetup(input: {
    body: LlmPlatformProviderSetupInput;
    actorId: string | null;
    /** Internal seam: the HTTP layer audits the verification outcome once the setup committed. */
    onVerification?: (verification: ProviderCredentialVerification) => void;
  }): Promise<LlmPlatformProviderSetup> {
    const body = input.body;
    const at = now();
    const providerInput = body.provider;
    const baseUrl = normalizeProviderBaseUrl(
      providerInput.kind,
      providerInput.baseUrl ?? null,
      "platform",
    );
    await assertProviderNameAvailable("platform", null, providerInput.name);
    const providerId = randomId();
    const providerRecord = newProviderRecord({
      id: providerId,
      scope: "platform",
      orgId: null,
      body: providerInput,
      baseUrl,
      actorId: input.actorId,
      at,
    });

    const credentialInput = body.credential;
    const { label, apiKey, expiresAt } = parseSetupCredential(credentialInput, at);
    const selectedModels = selectSetupModels(body.models);

    // Expand the setup's `{ modelId }` refs to the new provider id and validate them through the
    // same credential policy rules as `createCredential`: own-provider, selected/available, and
    // default inside the allowlist when one is configured.
    const setupCatalog: Catalog = {
      providers: new Map([[providerId, providerRecord]]),
      models: new Map(
        mergeSetupModelRows([], selectedModels, at, {
          providerId,
          newId: (index) => `setup-model-${index}`,
        }).effective.map((row) => [
          modelKey({ providerId: row.providerId, modelId: row.modelId }),
          row,
        ]),
      ),
    };
    const { allowlist, defaultModel } = expandSetupCredentialRefs(providerId, credentialInput);
    validateCredentialModelPolicy(setupCatalog, providerId, allowlist, defaultModel);

    const verification = await verifySetupCredential({
      provider: providerRecord,
      apiKey,
      verification: body.verification,
    });

    const credentialId = randomId();
    const credentialRecord = setupCredentialRecord({
      credentialId,
      providerId,
      label,
      apiKey,
      expiresAt,
      credential: credentialInput,
      allowlist,
      defaultModel,
      actorId: input.actorId,
      at,
    });
    const stored: LlmProviderSetupResult = await persistSetupCredential({
      credential: credentialRecord,
      apiKey,
      commit: () =>
        storage.insertProviderSetup({
          provider: providerRecord,
          credential: credentialRecord,
          models: selectedModels.map((entry) => ({
            modelId: entry.modelId,
            displayName: entry.displayName,
            source: entry.source,
            metadata: {},
          })),
          at,
        }),
    });
    // The setup committed: publish a required-mode outcome now (the route audits after commit).
    // A skipped verification has no outcome and never calls the callback.
    if (verification) input.onVerification?.(verification);
    return {
      provider: toProviderDto(stored.provider),
      credential: toCredentialDto(stored.credential, {
        name: stored.provider.name,
        kind: stored.provider.kind,
      }),
      models: stored.models
        .map(toModelDto)
        .sort((a, b) => a.modelId.localeCompare(b.modelId) || a.id.localeCompare(b.id)),
    };
  }

  /**
   * L119: Add key to an existing platform provider with an atomic selected-model import/merge.
   * Validation covers the credential fields, the provider's own scope, and default/allowlist
   * membership against the existing available catalogue plus the selected rows (after the storage
   * merge rules, so a disabled fetched row cannot become a default). Order: verify draft key →
   * Vault put → one storage transaction; a failed transaction retires the Vault secret, and the
   * callback fires only after commit. No provider row is created.
   */
  async function createPlatformCredentialSetup(input: {
    body: LlmPlatformCredentialSetupInput;
    actorId: string | null;
    onVerification?: (verification: ProviderCredentialVerification) => void;
  }): Promise<LlmPlatformCredentialSetup> {
    const body = input.body;
    const at = now();
    const provider = await requireProviderInScope(body.providerId, {
      scope: "platform",
      orgId: null,
    });
    const credentialInput = body.credential;
    const { label, apiKey, expiresAt } = parseSetupCredential(credentialInput, at);
    const selectedModels = selectSetupModels(body.models);

    const existingModels = await storage.listModels({ providerId: provider.id });
    const effectiveCatalog: Catalog = {
      providers: new Map([[provider.id, provider]]),
      models: new Map(
        mergeSetupModelRows(existingModels, selectedModels, at, {
          providerId: provider.id,
          newId: (index) => `setup-model-${index}`,
        }).effective.map((row) => [
          modelKey({ providerId: row.providerId, modelId: row.modelId }),
          row,
        ]),
      ),
    };
    const { allowlist, defaultModel } = expandSetupCredentialRefs(provider.id, credentialInput);
    validateCredentialModelPolicy(effectiveCatalog, provider.id, allowlist, defaultModel);

    const verification = await verifySetupCredential({
      provider,
      apiKey,
      verification: body.verification,
    });

    const credentialId = randomId();
    const credentialRecord = setupCredentialRecord({
      credentialId,
      providerId: provider.id,
      label,
      apiKey,
      expiresAt,
      credential: credentialInput,
      allowlist,
      defaultModel,
      actorId: input.actorId,
      at,
    });
    const stored: LlmCredentialSetupResult = await persistSetupCredential({
      credential: credentialRecord,
      apiKey,
      commit: () =>
        storage.insertCredentialSetup({
          providerId: provider.id,
          credential: credentialRecord,
          models: selectedModels.map((entry) => ({
            modelId: entry.modelId,
            displayName: entry.displayName,
            source: entry.source,
            metadata: {},
          })),
          at,
        }),
    });
    // A skipped verification has no outcome and never calls the callback (audited as unverified).
    if (verification) input.onVerification?.(verification);
    return {
      credential: toCredentialDto(stored.credential, {
        name: provider.name,
        kind: provider.kind,
      }),
      models: stored.models
        .map(toModelDto)
        .sort((a, b) => a.modelId.localeCompare(b.modelId) || a.id.localeCompare(b.id)),
    };
  }

  // -------------------------------------------------------------------------
  // Credentials
  // -------------------------------------------------------------------------

  async function listCredentials(ref: ScopeRef): Promise<LlmCredentialDto[]> {
    assertScopeOrg(ref);
    const catalog = await loadCatalog(ref);
    const query =
      ref.scope === "platform"
        ? { scope: "platform" as const }
        : ({ scope: "org", orgId: ref.orgId, funding: "tenant" as const } as const);
    const records = await storage.listCredentials(query);
    return records
      .filter((record) =>
        ref.scope === "platform"
          ? isPlatformCredentialRecord(record)
          : isTenantCredentialRecord(record, ref.orgId ?? ""),
      )
      .map((record) => credentialDto(record, catalog));
  }

  async function getCredential(
    ref: ScopeRef & { credentialId: string },
  ): Promise<LlmCredentialDto> {
    const catalog = await loadCatalog(ref);
    const credential = await requireCredentialInScope(ref.credentialId, ref);
    return credentialDto(credential, catalog);
  }

  function validateCredentialModelPolicy(
    catalog: Catalog,
    providerId: string,
    allowlist: LlmModelRef[] | null,
    defaultModel: LlmModelRef | null,
  ): void {
    for (const ref of allowlist ?? []) {
      if (ref.providerId !== providerId) {
        throw llmError(
          "LLM_MODEL_NOT_ALLOWED",
          "A credential allowlist may only name models of its own provider",
          { model: ref, providerId },
        );
      }
      assertModelAvailable(catalog, ref, "modelAllowlist");
    }
    if (defaultModel) {
      if (defaultModel.providerId !== providerId) {
        throw llmError(
          "LLM_MODEL_NOT_ALLOWED",
          "A credential default model must belong to its own provider",
          { model: defaultModel, providerId },
        );
      }
      assertModelAvailable(catalog, defaultModel, "defaultModel");
      if (
        allowlist !== null &&
        !allowlist.some((entry) => modelKey(entry) === modelKey(defaultModel))
      ) {
        throw llmError(
          "LLM_MODEL_NOT_ALLOWED",
          "The credential default model is outside its own allowlist",
          { model: defaultModel, providerId },
        );
      }
    }
  }

  async function createCredential(input: {
    scope: LlmScope;
    orgId: string | null;
    body: LlmCredentialCreateInput;
    actorId: string | null;
    /** Internal seam: the HTTP layer audits the verification outcome beside the created row. */
    onVerification?: (verification: ProviderCredentialVerification) => void;
  }): Promise<LlmCredentialDto> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    assertScopeOrg(ref);
    // Tenant (org-scope) creation is BYOK only: no self-declared platform funding, no platform
    // governance fields (trial/expiresAt). Platform admin creates platform-funded credentials.
    assertOrgCredentialCreateGovernance(input.scope, input.body);
    const catalog = await loadCatalog(ref);
    const provider = requireProviderVisible(catalog, input.body.providerId, ref);
    if (input.scope === "platform" && provider.scope !== "platform") {
      throw llmError(
        "LLM_PROVIDER_NOT_FOUND",
        "A platform credential requires a platform provider",
        {
          providerId: provider.id,
        },
      );
    }
    const funding = input.scope === "platform" ? ("platform" as const) : ("tenant" as const);
    if (
      input.scope === "platform" &&
      input.body.funding !== undefined &&
      input.body.funding !== "platform"
    ) {
      throw llmError(
        "LLM_CREDENTIAL_INVALID",
        "A platform-scoped credential must be funded by the platform",
        {
          field: "funding",
        },
      );
    }
    const expiresAt = parseOptionalDate(input.body.expiresAt, "expiresAt") ?? null;
    if (expiresAt && expiresAt.getTime() <= now().getTime()) {
      throw llmError("LLM_CREDENTIAL_INVALID", "expiresAt must be in the future", {
        field: "expiresAt",
      });
    }
    const allowlist = input.body.modelAllowlist ?? null;
    const defaultModel = input.body.defaultModel ?? null;
    validateCredentialModelPolicy(catalog, provider.id, allowlist, defaultModel);
    const apiKey = input.body.apiKey.trim();
    const verification = await assertCredentialVerifiable(provider, apiKey);
    input.onVerification?.(verification);

    const at = now();
    const id = randomId();
    const vaultPath = credentialVaultPath({
      prefix: pathPrefix,
      scope: input.scope,
      orgId: input.orgId,
      credentialId: id,
    });
    await vault.put(vaultPath, { apiKey });
    const record: LlmCredentialRecord = {
      id,
      providerId: provider.id,
      scope: input.scope,
      orgId: input.orgId,
      label: input.body.label.trim(),
      vaultPath,
      vaultKey: "apiKey",
      funding,
      status: "active",
      expiresAt,
      modelAllowlist: allowlist,
      defaultModel,
      limits: normalizeLimitsInput(input.body.limits),
      governance: {},
      last4: last4Of(apiKey),
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: at,
      updatedAt: at,
    };
    try {
      await storage.insertCredential(record);
    } catch (cause) {
      // The row is the source of truth; a secret without a row must not linger in Vault.
      try {
        await vault.retire(vaultPath);
      } catch (retireCause) {
        noteSwallowed("llm.service#create-credential-vault-rollback", retireCause);
      }
      throw cause;
    }
    return credentialDto(record, catalog);
  }

  async function updateCredential(input: {
    scope: LlmScope;
    orgId: string | null;
    credentialId: string;
    body: LlmCredentialUpdateInput;
    actorId: string | null;
  }): Promise<LlmCredentialDto> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    const record = await requireCredentialInScope(input.credentialId, ref);
    if (record.status === "revoked") {
      throw llmError("LLM_CREDENTIAL_REVOKED", "A revoked LLM credential cannot be edited", {
        credentialId: record.id,
      });
    }
    if (input.body.expiresAt !== undefined && input.scope !== "platform") {
      throw llmError(
        "LLM_CREDENTIAL_INVALID",
        "Expiry is platform governance and is not allowed on an organization credential",
        { field: "expiresAt" },
      );
    }
    const nextAllowlist =
      input.body.modelAllowlist !== undefined ? input.body.modelAllowlist : record.modelAllowlist;
    const nextDefault =
      input.body.defaultModel !== undefined ? input.body.defaultModel : record.defaultModel;
    if (input.body.modelAllowlist !== undefined || input.body.defaultModel !== undefined) {
      validateCredentialModelPolicy(catalog, record.providerId, nextAllowlist, nextDefault);
    }
    const updated = await storage.updateCredential(
      record.id,
      {
        ...(input.body.label !== undefined ? { label: input.body.label.trim() } : {}),
        ...(input.body.modelAllowlist !== undefined ? { modelAllowlist: nextAllowlist } : {}),
        ...(input.body.defaultModel !== undefined ? { defaultModel: nextDefault } : {}),
        ...(input.body.limits !== undefined
          ? { limits: mergeLimits(input.body.limits, record.limits) }
          : {}),
        ...(input.body.expiresAt !== undefined
          ? { expiresAt: input.body.expiresAt === null ? null : new Date(input.body.expiresAt) }
          : {}),
        updatedBy: input.actorId,
      },
      now(),
    );
    if (!updated) {
      throw llmError("LLM_CREDENTIAL_NOT_FOUND", "The LLM credential was not found", {
        credentialId: input.credentialId,
      });
    }
    return credentialDto(updated, catalog);
  }

  async function rotateCredential(input: {
    scope: LlmScope;
    orgId: string | null;
    credentialId: string;
    body: LlmCredentialRotateInput;
    actorId: string | null;
    /** Internal seam: the HTTP layer audits the verification outcome beside the rotation. */
    onVerification?: (verification: ProviderCredentialVerification) => void;
  }): Promise<LlmCredentialDto> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    const record = await requireCredentialInScope(input.credentialId, ref);
    if (record.status === "revoked") {
      throw llmError("LLM_CREDENTIAL_REVOKED", "A revoked LLM credential cannot be rotated", {
        credentialId: record.id,
      });
    }
    const apiKey = input.body.apiKey.trim();
    const provider = catalog.providers.get(record.providerId);
    if (!provider) {
      throw llmError("LLM_PROVIDER_NOT_FOUND", "The credential's provider was not found", {
        providerId: record.providerId,
      });
    }
    const verification = await assertCredentialVerifiable(provider, apiKey);
    input.onVerification?.(verification);
    // Write a new version at the immutable path; the DB row changes only after Vault accepted it.
    await vault.put(record.vaultPath, { apiKey });
    const updated = await storage.updateCredential(
      record.id,
      { last4: last4Of(apiKey), updatedBy: input.actorId },
      now(),
    );
    if (!updated) {
      throw llmError("LLM_CREDENTIAL_NOT_FOUND", "The LLM credential was not found", {
        credentialId: input.credentialId,
      });
    }
    return credentialDto(updated, catalog);
  }

  async function setCredentialStatus(input: {
    scope: LlmScope;
    orgId: string | null;
    credentialId: string;
    status: "active" | "disabled" | "revoked";
    reason?: string | null;
    actorId: string | null;
  }): Promise<LlmCredentialDto> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    const record = await requireCredentialInScope(input.credentialId, ref);
    const at = now();
    const transition = transitionCredentialStatus(record, input.status, {
      actorId: input.actorId ?? "system",
      now: at,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    });
    const updated = await storage.updateCredential(
      record.id,
      { ...transition.patch, updatedBy: input.actorId },
      at,
    );
    if (!updated) {
      throw llmError("LLM_CREDENTIAL_NOT_FOUND", "The LLM credential was not found", {
        credentialId: input.credentialId,
      });
    }
    if (transition.retireSecret) {
      // The row is already revoked (fail-closed); retiring the Vault value is cleanup and must not
      // turn a successful revocation into a Vault-outage failure. The next revoke retires again.
      try {
        await vault.retire(record.vaultPath);
      } catch (cause) {
        noteSwallowed("llm.service#revoke-vault-retire", cause);
      }
    }
    return credentialDto(updated, catalog);
  }

  async function readStoredSecret(credential: LlmCredentialRecord): Promise<string> {
    const secret = await vault.get(credential.vaultPath);
    if (!secret || secret.apiKey.trim().length === 0) {
      throw llmError(
        "LLM_CREDENTIAL_SECRET_MISSING",
        "The LLM credential has no stored secret in Vault",
        { credentialId: credential.id },
      );
    }
    return secret.apiKey.trim();
  }

  function endpointInputFor(
    provider: LlmProviderRecord,
    apiKey: string,
  ): {
    providerId: string;
    providerScope: LlmProviderRecord["scope"];
    kind: LlmProviderKind;
    baseUrl: string | null;
    apiKey: string;
    verification: ReturnType<typeof resolveProviderVerificationProfile>;
  } {
    return {
      providerId: provider.id,
      providerScope: provider.scope,
      kind: provider.kind,
      baseUrl: provider.baseUrl,
      apiKey,
      verification: resolveProviderVerificationProfile(provider),
    };
  }

  /**
   * D-043: a key being stored/rotated gets the same verification profile as a test. A provider
   * with an authenticated check is validated before the secret is written; a provider with no
   * authenticated check is stored honestly unverified without a network call.
   */
  async function assertCredentialVerifiable(
    provider: LlmProviderRecord,
    apiKey: string,
  ): Promise<ProviderCredentialVerification> {
    return endpoint.verifyCredential(endpointInputFor(provider, apiKey));
  }

  /**
   * L120: the guided setups' verification gate. `required` behaves exactly as before (endpoint
   * verification before Vault/storage); `skip` makes no endpoint call but still validates the
   * provider base URL/SSRF posture and verification profile, and returns null so the outcome
   * callback is never invoked (the route audits `credentialVerified:false` / "none").
   */
  async function verifySetupCredential(input: {
    provider: LlmProviderRecord;
    apiKey: string;
    verification: LlmPlatformProviderSetupInput["verification"];
  }): Promise<ProviderCredentialVerification | null> {
    if (input.verification === "skip") {
      assertProviderBaseUrlAllowed(
        input.provider.kind,
        input.provider.baseUrl,
        input.provider.scope,
      );
      resolveProviderVerificationProfile(input.provider);
      return null;
    }
    return assertCredentialVerifiable(input.provider, input.apiKey);
  }

  async function testCredential(input: {
    scope: LlmScope;
    orgId: string | null;
    credentialId: string;
    body?: LlmCredentialTestInput;
  }): Promise<LlmProviderTestResult> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    const record = await requireCredentialInScope(input.credentialId, ref);
    const provider = catalog.providers.get(record.providerId);
    if (!provider) {
      throw llmError("LLM_PROVIDER_NOT_FOUND", "The credential's provider was not found", {
        providerId: record.providerId,
      });
    }
    const draftKey = input.body?.apiKey?.trim();
    let apiKey: string;
    if (draftKey) {
      apiKey = draftKey;
    } else {
      const stateError = credentialStateError(record, now());
      if (stateError) throw stateError;
      apiKey = await readStoredSecret(record);
    }
    const listing = await endpoint.listModels(endpointInputFor(provider, apiKey));
    return {
      ok: true,
      credentialVerified: listing.credentialVerified,
      verificationMethod: listing.verificationMethod,
      providerId: provider.id,
      providerKind: provider.kind,
      baseUrl: provider.baseUrl,
      latencyMs: listing.latencyMs,
      models: listingModelDtos(listing),
    };
  }

  /**
   * Preview the models a provider would list for a draft key, without storing the key or any model rows.
   * The provider is resolved through the same visibility rule as the other reads; the endpoint client
   * still re-validates the base URL so a preview cannot be steered at an internal address.
   */
  async function previewProviderModels(input: {
    orgId: string;
    providerId: string;
    body: LlmProviderModelPreviewInput;
  }): Promise<LlmProviderTestResult> {
    // Tenant-only discovery; the platform console uses its stored-key test/refresh path.
    const ref: ScopeRef = { scope: "org", orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    const provider = requireProviderVisible(catalog, input.providerId, ref);
    const listing = await endpoint.listModels(endpointInputFor(provider, input.body.apiKey.trim()));
    return {
      ok: true,
      credentialVerified: listing.credentialVerified,
      verificationMethod: listing.verificationMethod,
      providerId: provider.id,
      providerKind: provider.kind,
      // An org-facing preview never exposes a platform provider's internal endpoint; the route
      // therefore needs no second provider read.
      baseUrl: provider.scope === "platform" ? null : provider.baseUrl,
      latencyMs: listing.latencyMs,
      models: listingModelDtos(listing),
    };
  }

  async function refreshModels(input: {
    scope: LlmScope;
    orgId: string | null;
    credentialId: string;
  }): Promise<LlmModelRefreshApplyResult> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    const record = await requireCredentialInScope(input.credentialId, ref);
    if (record.status === "revoked") {
      throw llmError("LLM_CREDENTIAL_REVOKED", "A revoked LLM credential cannot refresh models", {
        credentialId: record.id,
      });
    }
    // Catalogue writes require provider ownership: an org may only refresh models for its own
    // org-scoped provider; a BYOK key on a platform provider reads the platform catalogue instead.
    const provider = requireProviderOwnedForCatalogue(catalog, record.providerId, ref);
    const apiKey = await readStoredSecret(record);
    const listing = await endpoint.listModels(endpointInputFor(provider, apiKey));
    const applied = await storage.applyModelFetch(provider.id, listing.models, now());
    return {
      providerId: provider.id,
      credentialId: record.id,
      models: applied.models.map(toModelDto),
      fetched: listing.models.length,
      credentialVerified: listing.credentialVerified,
      verificationMethod: listing.verificationMethod,
    };
  }

  /**
   * D-044: the request path only validates the target and enqueues a provider-keyed job; it never
   * calls the provider or imports rows inline. The read path reuses the same target validation so
   * an org cannot probe another provider's attempt.
   */
  async function managePlatformProviderModels(input: {
    providerId: string;
    body: {
      models: Array<{
        modelId: string;
        displayName?: string | null;
        source: "fetched" | "manual";
      }>;
      availableModelIds: string[];
    };
    actorId: string | null;
  }): Promise<{ models: LlmModelDto[] }> {
    const provider = await requireProviderInScope(input.providerId, {
      scope: "platform",
      orgId: null,
    });
    const existing = await storage.listModels({ providerId: provider.id });
    const existingById = new Map(existing.map((row) => [row.modelId, row]));
    const candidates = new Map(input.body.models.map((row) => [row.modelId, row]));
    const desired = new Set(input.body.availableModelIds);
    const insert: Array<{
      modelId: string;
      displayName: string | null;
      source: "fetched" | "manual";
      available: boolean;
    }> = [];
    for (const modelId of desired) {
      if (existingById.has(modelId)) continue;
      const candidate = candidates.get(modelId);
      if (!candidate) {
        throw llmError("LLM_MODEL_NOT_FOUND", "The model was not found", { modelId });
      }
      insert.push({
        modelId,
        displayName: candidate.displayName ?? null,
        source: candidate.source === "manual" ? "manual" : "fetched",
        available: true,
      });
    }
    const setAvailability: Array<{ modelId: string; available: boolean }> = [];
    for (const row of existing) {
      const want = desired.has(row.modelId);
      if (row.available !== want) setAvailability.push({ modelId: row.modelId, available: want });
    }
    const rows = await storage.manageModels(provider.id, { insert, setAvailability }, now());
    return {
      models: rows
        .map(toModelDto)
        .sort((a, b) => a.modelId.localeCompare(b.modelId) || a.id.localeCompare(b.id)),
    };
  }

  async function refreshTarget(input: {
    scope: LlmScope;
    orgId: string | null;
    credentialId: string;
  }): Promise<{ record: LlmCredentialRecord; provider: LlmProviderRecord }> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    const record = await requireCredentialInScope(input.credentialId, ref);
    if (record.status === "revoked") {
      throw llmError("LLM_CREDENTIAL_REVOKED", "A revoked LLM credential cannot refresh models", {
        credentialId: record.id,
      });
    }
    // Catalogue writes require provider ownership: an org may only refresh models for its own
    // org-scoped provider; a BYOK key on a platform provider reads the platform catalogue instead.
    const provider = requireProviderOwnedForCatalogue(catalog, record.providerId, ref);
    return { record, provider };
  }

  async function requestModelRefresh(input: {
    scope: LlmScope;
    orgId: string | null;
    credentialId: string;
    actorId: string | null;
    actorType: "user" | "service";
    auditOrgId: string;
  }): Promise<{ enqueued: boolean; attempt: LlmModelRefreshAttempt }> {
    const { record, provider } = await refreshTarget(input);
    // Validate the stored secret now so a missing Vault value is a typed request failure instead of
    // a job that fails later for an operator who cannot see the page again.
    await readStoredSecret(record);
    if (!refreshQueue) {
      throw llmError("LLM_MODEL_REFRESH_UNAVAILABLE", "The model refresh queue is not configured", {
        providerId: provider.id,
      });
    }
    try {
      return await refreshQueue.enqueue({
        providerId: provider.id,
        credentialId: record.id,
        scope: input.scope,
        orgId: input.orgId,
        auditOrgId: input.auditOrgId,
        actorId: input.actorId,
        actorType: input.actorType,
      });
    } catch (cause) {
      if (isLlmError(cause)) throw cause;
      throw llmError(
        "LLM_MODEL_REFRESH_UNAVAILABLE",
        "The model refresh queue is unavailable; retry the refresh",
        { providerId: provider.id },
      );
    }
  }

  async function getModelRefreshAttempt(input: {
    scope: LlmScope;
    orgId: string | null;
    credentialId: string;
  }): Promise<LlmModelRefreshAttempt | null> {
    const { record, provider } = await refreshTarget(input);
    if (!refreshQueue) {
      throw llmError("LLM_MODEL_REFRESH_UNAVAILABLE", "The model refresh queue is not configured", {
        providerId: provider.id,
      });
    }
    try {
      return await refreshQueue.read(provider.id, record.id);
    } catch (cause) {
      if (isLlmError(cause)) throw cause;
      throw llmError(
        "LLM_MODEL_REFRESH_UNAVAILABLE",
        "The model refresh queue is unavailable; retry the refresh",
        { providerId: provider.id },
      );
    }
  }

  // -------------------------------------------------------------------------
  // Models
  // -------------------------------------------------------------------------

  async function listModels(input: {
    scope: LlmScope;
    orgId: string | null;
    providerId?: string;
  }): Promise<LlmModelDto[]> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    if (input.providerId) {
      requireProviderVisible(catalog, input.providerId, ref);
      const rows = await storage.listModels({ providerId: input.providerId });
      return filterOrgVisibleModels(rows, ref, catalog).map(toModelDto);
    }
    const providerIds = [...catalog.providers.keys()];
    if (providerIds.length === 0) return [];
    const rows = await storage.listModels({ providerIds });
    return filterOrgVisibleModels(rows, ref, catalog).map(toModelDto);
  }

  /**
   * Tenant-facing catalogue: platform rows are offered only when available (a disabled platform
   * model disappears from the tenant console even though the row stays for the platform admin).
   * Org-owned rows keep unavailable entries so the tenant can re-enable them.
   */
  function filterOrgVisibleModels(
    rows: LlmModelRecord[],
    ref: ScopeRef,
    catalog: Catalog,
  ): LlmModelRecord[] {
    if (ref.scope === "platform") return rows;
    return rows.filter((row) => {
      const provider = catalog.providers.get(row.providerId);
      if (!provider || provider.scope !== "platform") return true;
      return row.available;
    });
  }

  async function addManualModel(input: {
    scope: LlmScope;
    orgId: string | null;
    body: LlmModelCreateInput;
  }): Promise<LlmModelDto> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    requireProviderOwnedForCatalogue(catalog, input.body.providerId, ref);
    const existing = catalog.models.get(
      modelKey({ providerId: input.body.providerId, modelId: input.body.modelId }),
    );
    if (existing?.available && existing.source === "manual") return toModelDto(existing);
    const at = now();
    const row = await storage.upsertModel({
      providerId: input.body.providerId,
      modelId: input.body.modelId.trim(),
      displayName: input.body.displayName ?? existing?.displayName ?? null,
      source: "manual",
      available: true,
      lastSeenAt: existing?.lastSeenAt ?? null,
      metadata: existing?.metadata ?? {},
      at,
    });
    return toModelDto(row);
  }

  /**
   * D-039: write the admin's preview-selected models as fetched catalogue rows in one batch. The
   * provider must be org-owned (the cataloguing ownership rule is unchanged); the storage port owns
   * the single-statement merge that never flips source, re-enables a disabled fetched row or
   * touches manual rows.
   */
  async function importFetchedModels(input: {
    scope: LlmScope;
    orgId: string | null;
    providerId: string;
    body: LlmProviderModelImportInput;
  }): Promise<LlmModelDto[]> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    requireProviderOwnedForCatalogue(catalog, input.providerId, ref);
    const rows = await storage.importFetchedModels(
      input.providerId,
      input.body.models.map((entry) => ({
        modelId: entry.modelId,
        displayName: entry.displayName ?? null,
      })),
      now(),
    );
    return rows.map(toModelDto);
  }

  async function setModelAvailability(input: {
    scope: LlmScope;
    orgId: string | null;
    providerId: string;
    modelId: string;
    body: LlmModelAvailabilityInput;
  }): Promise<LlmModelDto> {
    const ref: ScopeRef = { scope: input.scope, orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    requireProviderOwnedForCatalogue(catalog, input.providerId, ref);
    const updated = await storage.setModelAvailable(
      input.providerId,
      input.modelId,
      input.body.available,
      now(),
    );
    if (!updated) {
      throw llmError(
        "LLM_MODEL_NOT_FOUND",
        `Model ${input.modelId} was not found for this provider`,
        {
          model: { providerId: input.providerId, modelId: input.modelId },
        },
      );
    }
    return toModelDto(updated);
  }

  // -------------------------------------------------------------------------
  // Policies
  // -------------------------------------------------------------------------

  async function getPlatformPolicy(): Promise<LlmPlatformPolicyDto> {
    return toPlatformPolicyDto((await storage.getPlatformPolicy()) ?? EMPTY_PLATFORM_POLICY);
  }

  async function setPlatformPolicy(input: {
    body: LlmPlatformPolicyInput;
    actorId: string | null;
  }): Promise<LlmPlatformPolicyDto> {
    const ref: ScopeRef = { scope: "platform", orgId: null };
    const catalog = await loadCatalog(ref);
    const existing = await storage.getPlatformPolicy();
    const body = input.body;
    // PATCH-like merge: omitted fields keep the stored value; explicit null clears; supplied replaces.
    const write: PlatformPolicyWrite = {
      id: PLATFORM_POLICY_ID,
      defaultModel: mergeNullable(body.defaultModel, existing?.defaultModel ?? null),
      defaultCredentialId: mergeNullable(
        body.defaultCredentialId,
        existing?.defaultCredentialId ?? null,
      ),
      limitDefaults: mergeLimits(body.limitDefaults, existing?.limitDefaults),
      hardCaps: mergeLimits(body.hardCaps, existing?.hardCaps),
      userDefaults: mergeLimits(body.userDefaults, existing?.userDefaults),
      alertThresholds: mergeNullable(body.alertThresholds, existing?.alertThresholds ?? null),
      updatedBy: input.actorId,
    };
    if (write.defaultModel) {
      assertModelAvailable(catalog, write.defaultModel, "defaultModel");
    }
    if (write.defaultCredentialId) {
      const credential = await storage.getCredential(write.defaultCredentialId);
      if (credential?.scope !== "platform" || credential.funding !== "platform") {
        throw llmError(
          "LLM_CREDENTIAL_NOT_FOUND",
          "The default platform credential was not found",
          {
            credentialId: write.defaultCredentialId,
          },
        );
      }
    }
    const saved = await storage.upsertPlatformPolicy(write, now());
    return toPlatformPolicyDto(saved);
  }

  async function getPlatformOrgPolicy(orgId: string): Promise<LlmPlatformOrgPolicyDto | null> {
    const record = await storage.getPlatformOrgPolicy(orgId);
    return record ? toPlatformOrgPolicyDto(record) : null;
  }

  async function listPlatformOrgPolicies(): Promise<LlmPlatformOrgPolicyDto[]> {
    const records = await storage.listPlatformOrgPolicies();
    return records.map(toPlatformOrgPolicyDto);
  }

  async function setPlatformOrgPolicy(input: {
    orgId: string;
    body: LlmPlatformOrgPolicyInput;
    actorId: string | null;
  }): Promise<LlmPlatformOrgPolicyDto> {
    const ref: ScopeRef = { scope: "platform", orgId: null };
    const catalog = await loadCatalog(ref);
    const existing = await storage.getPlatformOrgPolicy(input.orgId);
    const body = input.body;
    const trialEnd = parseOptionalDate(body.trialEnd, "trialEnd");
    const expiresAt = parseOptionalDate(body.expiresAt, "expiresAt");
    // PATCH-like merge: omitted fields keep the stored value (a disabled override stays disabled
    // unless `enabled: true` is sent; a limits-only update keeps allowlists/expiry/credentials).
    const write: PlatformOrgPolicyWrite = {
      orgId: input.orgId,
      enabled: body.enabled ?? existing?.enabled ?? true,
      fundingOverride: mergeNullable(body.fundingOverride, existing?.fundingOverride ?? null),
      defaultModel: mergeNullable(body.defaultModel, existing?.defaultModel ?? null),
      allowedModels: mergeNullable(body.allowedModels, existing?.allowedModels ?? null),
      allowedProviders: mergeNullable(body.allowedProviders, existing?.allowedProviders ?? null),
      limits: mergeLimits(body.limits, existing?.limits),
      userLimits: mergeLimitsMap(body.userLimits, existing?.userLimits),
      credentialIds: mergeNullable(body.credentialIds, existing?.credentialIds ?? null),
      trialEnd: mergeParsedDate(trialEnd, existing?.trialEnd ?? null),
      reason: mergeNullable(body.reason, existing?.reason ?? null),
      expiresAt: mergeParsedDate(expiresAt, existing?.expiresAt ?? null),
      alertThresholds: mergeNullable(body.alertThresholds, existing?.alertThresholds ?? null),
      updatedBy: input.actorId,
    };
    for (const providerId of write.allowedProviders ?? []) {
      if (!catalog.providers.has(providerId)) {
        throw llmError("LLM_PROVIDER_NOT_FOUND", "The allowlisted provider was not found", {
          providerId,
        });
      }
    }
    for (const model of write.allowedModels ?? []) {
      assertModelAvailable(catalog, model, "allowedModels");
    }
    if (write.defaultModel) {
      assertModelAvailable(catalog, write.defaultModel, "defaultModel");
      assertModelInList(write.allowedModels, write.defaultModel, "defaultModel");
    }
    for (const credentialId of write.credentialIds ?? []) {
      const credential = await storage.getCredential(credentialId);
      if (credential?.scope !== "platform" || credential.funding !== "platform") {
        throw llmError(
          "LLM_CREDENTIAL_NOT_FOUND",
          "The referenced platform credential was not found",
          {
            credentialId,
          },
        );
      }
    }
    const saved = await storage.upsertPlatformOrgPolicy(write, now());
    return toPlatformOrgPolicyDto(saved);
  }

  /**
   * Remove a per-org override entirely (HTTP `DELETE`). The row is gone, so every layer that read
   * the override sees "no override": defaults, platform limits and the platform allowlist apply
   * again, exactly as if it had never been granted. Idempotent: deleting an absent override is a
   * no-op success.
   */
  async function deletePlatformOrgPolicy(orgId: string): Promise<void> {
    await storage.deletePlatformOrgPolicy(orgId);
  }

  async function getOrgPolicy(orgId: string): Promise<LlmOrgPolicyDto> {
    return toOrgPolicyDto((await storage.getOrgPolicy(orgId)) ?? emptyOrgPolicy(orgId));
  }

  async function setOrgPolicy(input: {
    orgId: string;
    body: LlmOrgPolicyInput;
    actorId: string | null;
  }): Promise<LlmOrgPolicyDto> {
    const ref: ScopeRef = { scope: "org", orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    const existing = await storage.getOrgPolicy(input.orgId);
    const body = input.body;
    // PATCH-like merge: omitted fields keep the stored value; explicit null clears; supplied arrays/
    // scalars replace. Nested maps merge entry/field-wise (see validation.ts): limits caps,
    // userDefaults caps, defaultCredentialPerProvider entries and scoped overrides never drop
    // siblings the patch did not mention.
    const write: OrgPolicyWrite = {
      orgId: input.orgId,
      defaultModel: mergeNullable(body.defaultModel, existing?.defaultModel ?? null),
      allowedModels: mergeNullable(body.allowedModels, existing?.allowedModels ?? null),
      limits: mergeLimits(body.limits, existing?.limits),
      defaultCredentialId: mergeNullable(
        body.defaultCredentialId,
        existing?.defaultCredentialId ?? null,
      ),
      defaultCredentialPerProvider: mergeStringRecord(
        body.defaultCredentialPerProvider,
        existing?.defaultCredentialPerProvider,
      ),
      userDefaults: mergeLimits(body.userDefaults, existing?.userDefaults),
      agentTypeOverrides: validateScopedPolicies(
        mergeScopedMap(body.agentTypeOverrides, existing?.agentTypeOverrides),
        catalog,
        "agentTypeOverrides",
      ),
      channelOverrides: validateScopedPolicies(
        mergeScopedMap(body.channelOverrides, existing?.channelOverrides),
        catalog,
        "channelOverrides",
      ),
      allowPlatformFallback: body.allowPlatformFallback ?? existing?.allowPlatformFallback ?? false,
      alertThresholds: mergeNullable(body.alertThresholds, existing?.alertThresholds ?? null),
      updatedBy: input.actorId,
    };
    for (const model of write.allowedModels ?? []) {
      assertModelAvailable(catalog, model, "allowedModels");
    }
    if (write.defaultModel) {
      assertModelAvailable(catalog, write.defaultModel, "defaultModel");
      assertModelInList(write.allowedModels, write.defaultModel, "defaultModel");
    }
    if (write.defaultCredentialId) {
      await assertOrgCredentialForOrg(
        write.defaultCredentialId,
        input.orgId,
        "defaultCredentialId",
      );
    }
    for (const [providerId, credentialId] of Object.entries(write.defaultCredentialPerProvider)) {
      if (!catalog.providers.has(providerId)) {
        throw llmError("LLM_PROVIDER_NOT_FOUND", "The default-credential provider was not found", {
          field: "defaultCredentialPerProvider",
          providerId,
        });
      }
      const credential = await assertOrgCredentialForOrg(
        credentialId,
        input.orgId,
        `defaultCredentialPerProvider.${providerId}`,
      );
      // A per-provider default must belong to that provider: an org credential for provider B
      // cannot be configured as provider A's default (L1 review round 2 finding 6).
      if (credential.providerId !== providerId) {
        throw llmError(
          "LLM_CREDENTIAL_INVALID",
          "The default credential does not belong to the provider it is configured for",
          {
            field: `defaultCredentialPerProvider.${providerId}`,
            providerId,
            credentialId,
          },
        );
      }
    }
    for (const [scopeKey, scopes] of [
      ["agentTypeOverrides", write.agentTypeOverrides],
      ["channelOverrides", write.channelOverrides],
    ] as const) {
      for (const [key, scope] of Object.entries(scopes)) {
        if (scope.defaultCredentialId) {
          await assertOrgCredentialForOrg(
            scope.defaultCredentialId,
            input.orgId,
            `${scopeKey}.${key}.defaultCredentialId`,
          );
        }
      }
    }
    const at = now();
    const proposed: OrgPolicyRecord = {
      ...write,
      id: existing?.id ?? "",
      createdAt: existing?.createdAt ?? null,
      updatedAt: at,
    };
    const ctx = await contextWith(input.orgId, null, { orgPolicy: proposed });
    if (write.defaultModel) {
      await assertDefaultInEffectiveSet(
        resolveEffectivePolicy(ctx),
        write.defaultModel,
        "org policy",
      );
    }
    // Scoped overrides are validated against the effective set for **that scope** (not only the
    // catalogue/own allowlist): an agent-type or channel default must be selectable under the
    // funding path, org allowlist and scope layers that will evaluate it.
    //
    // NOTE: this re-validates **every merged** scope on every PATCH, not only the scopes supplied in
    // the body — a patch that narrows the org allowlist/defaults can therefore be rejected because
    // an existing agent-type/channel override would become invalid. That all-or-nothing rule keeps
    // the stored policy runnable; the UI must send a coherent full form (or first adjust/remove the
    // affected scopes). Recorded for L4 in docs/progress/L2.md.
    for (const [key, scope] of Object.entries(write.agentTypeOverrides)) {
      if (!scope.defaultModel) continue;
      await assertDefaultInEffectiveSet(
        resolveEffectivePolicy({ ...ctx, agentType: key }),
        scope.defaultModel,
        `org policy agentTypeOverrides.${key}`,
      );
    }
    for (const [key, scope] of Object.entries(write.channelOverrides)) {
      if (!scope.defaultModel) continue;
      await assertDefaultInEffectiveSet(
        resolveEffectivePolicy({ ...ctx, channel: key }),
        scope.defaultModel,
        `org policy channelOverrides.${key}`,
      );
    }
    const saved = await storage.upsertOrgPolicy(write, at);
    return toOrgPolicyDto(saved);
  }

  async function getOrgMemberPolicy(
    orgId: string,
    userId: string,
  ): Promise<LlmOrgMemberPolicyDto | null> {
    const record = await storage.getOrgMemberPolicy(orgId, userId);
    return record ? toOrgMemberPolicyDto(record) : null;
  }

  async function setOrgMemberPolicy(input: {
    orgId: string;
    userId: string;
    body: LlmOrgMemberPolicyInput;
    actorId: string | null;
  }): Promise<LlmOrgMemberPolicyDto> {
    const ref: ScopeRef = { scope: "org", orgId: input.orgId };
    const catalog = await loadCatalog(ref);
    const existing = await storage.getOrgMemberPolicy(input.orgId, input.userId);
    const body = input.body;
    // PATCH-like merge: omitted fields keep the stored value; explicit null clears; supplied replaces.
    const write: OrgMemberPolicyWrite = {
      orgId: input.orgId,
      userId: input.userId,
      limits: mergeLimits(body.limits, existing?.limits),
      allowedModels: mergeNullable(body.allowedModels, existing?.allowedModels ?? null),
      defaultModel: mergeNullable(body.defaultModel, existing?.defaultModel ?? null),
      defaultCredentialId: mergeNullable(
        body.defaultCredentialId,
        existing?.defaultCredentialId ?? null,
      ),
      updatedBy: input.actorId,
    };
    for (const model of write.allowedModels ?? []) {
      assertModelAvailable(catalog, model, "allowedModels");
    }
    if (write.defaultModel) {
      assertModelAvailable(catalog, write.defaultModel, "defaultModel");
      assertModelInList(write.allowedModels, write.defaultModel, "defaultModel");
    }
    if (write.defaultCredentialId) {
      await assertOrgCredentialForOrg(
        write.defaultCredentialId,
        input.orgId,
        "defaultCredentialId",
      );
    }
    const at = now();
    if (write.defaultModel) {
      const proposed: OrgMemberPolicyRecord = {
        ...write,
        id: existing?.id ?? "",
        createdAt: existing?.createdAt ?? null,
        updatedAt: at,
      };
      const ctx = await contextWith(input.orgId, input.userId, { memberPolicy: proposed });
      const policy = resolveEffectivePolicy(ctx);
      await assertDefaultInEffectiveSet(policy, write.defaultModel, "member policy");
    }
    const saved = await storage.upsertOrgMemberPolicy(write, at);
    return toOrgMemberPolicyDto(saved);
  }

  // -------------------------------------------------------------------------
  // Selection / effective policy / usage
  // -------------------------------------------------------------------------

  function selectionService(): LlmSelectionService {
    if (!deps.selection) {
      throw llmError("LLM_SCHEMA_INVALID", "The LLM selection service is not wired");
    }
    return deps.selection;
  }

  async function resolveRunSelection(request: LlmRunSelectionInput): Promise<LlmRunSelection> {
    return selectionService().resolveRunSelection(request);
  }

  async function evaluateRunAdmission(
    request: LlmRunSelectionInput & { runTokensUsed?: number; upcomingTokens?: number },
  ): Promise<{
    admission: LlmLimitAdmission;
    selection: LlmRunSelection;
    usage: { org: number; user: number | null; credential: number | null };
    limits: LlmPathLimits;
  }> {
    const selection = await resolveRunSelection(request);
    // Reuse the usage selection already read for this path (org/user/first credential) — no second
    // round of monthly aggregate queries (review round 1 P2-6).
    const usage = selection.usage;
    const admission = evaluateLimitAdmission({
      limits: selection.limits,
      usage,
      userId: request.userId ?? null,
      credentialId: selection.defaultCredentialId,
      ...(request.runTokensUsed !== undefined ? { runTokensUsed: request.runTokensUsed } : {}),
      ...(request.upcomingTokens !== undefined ? { upcomingTokens: request.upcomingTokens } : {}),
    });
    return { admission, selection, usage, limits: selection.limits };
  }

  async function assertRunAdmission(
    request: LlmRunSelectionInput & { runTokensUsed?: number; upcomingTokens?: number },
  ): Promise<Awaited<ReturnType<typeof evaluateRunAdmission>>> {
    const result = await evaluateRunAdmission(request);
    assertLimitAdmission(result.admission);
    return result;
  }

  /**
   * Per-attempt admission for the concrete credential/model/funding the gateway is about to call
   * (LLM RFC §6.3; review round 1 P2-6 moved this from composition into the `llm` service).
   *
   * The run's first candidate was admitted by `assertRunAdmission`; a fallback key or cross-model
   * platform fallback has its own per-key cap. This resolves the path for the attempted model +
   * funding, validates the attempted credential against the resolved candidates (state/funding/
   * provider/model allowlist), layers that key's own caps over the path's org layers, and checks
   * org/user/key monthly + the per-run ceiling. Org/user usage is reused from the selection; only a
   * fallback key's own spend needs one compact `sumUsage` read.
   */
  async function assertAttemptAdmission(input: LlmAttemptAdmissionInput): Promise<void> {
    const selection = await resolveRunSelection({
      orgId: input.orgId,
      ...(input.userId !== undefined ? { userId: input.userId } : {}),
      ...(input.agentType !== undefined ? { agentType: input.agentType } : {}),
      ...(input.channel !== undefined ? { channel: input.channel } : {}),
      model: input.model,
      funding: input.funding,
    });
    const candidate = selection.credentials.find(
      (entry) => entry.credential.id === input.credentialId,
    );
    if (!candidate) {
      // Fail closed with the most specific typed reason available for the attempted key. The
      // selection already re-checked policy/allowlists; a key that is not in its candidate list is
      // revoked/disabled/expired, on another funding path/provider, or not allowed for this model.
      const record = await storage.getCredential(input.credentialId);
      if (!record) {
        throw llmError("LLM_CREDENTIAL_NOT_FOUND", "The attempted LLM credential was not found", {
          credentialId: input.credentialId,
        });
      }
      const stateError = credentialStateError(record, now());
      if (stateError) throw stateError;
      if (record.funding !== input.funding) {
        throw llmError(
          "LLM_INVALID_SELECTION",
          "The attempted credential's funding does not match the attempt's funding path",
          { credentialId: input.credentialId, funding: input.funding },
        );
      }
      const provider = await storage.getProvider(record.providerId);
      if (!provider) {
        throw llmError(
          "LLM_PROVIDER_NOT_FOUND",
          "The attempted credential's provider was not found",
          { providerId: record.providerId },
        );
      }
      if (provider.status !== "active") {
        throw llmError("LLM_PROVIDER_DISABLED", "The attempted credential's provider is disabled", {
          providerId: provider.id,
        });
      }
      if (input.providerId && input.providerId !== record.providerId) {
        throw llmError(
          "LLM_INVALID_SELECTION",
          "The attempted credential/model does not match the resolved route",
          { credentialId: input.credentialId, providerId: input.providerId },
        );
      }
      throw llmError(
        "LLM_NO_ELIGIBLE_CREDENTIAL",
        "The attempted credential is not eligible for this model/funding path",
        { credentialId: input.credentialId, model: input.model, funding: input.funding },
      );
    }
    if (
      candidate.credential.funding !== input.funding ||
      (input.providerId && candidate.provider.id !== input.providerId)
    ) {
      throw llmError(
        "LLM_INVALID_SELECTION",
        "The attempted credential/model does not match the resolved funding path",
        {
          credentialId: input.credentialId,
          ...(input.providerId ? { providerId: input.providerId } : {}),
          funding: input.funding,
        },
      );
    }
    const limits: LlmPathLimits = {
      org: selection.limits.org,
      user: selection.limits.user,
      credential: withLimits(selection.limits.org, candidate.credential.limits),
    };
    let usage: LlmMonthlyUsage;
    if (candidate.credential.id === selection.defaultCredentialId) {
      usage = selection.usage;
    } else {
      // Org/user totals are path aggregates (same for every key on the path); only the fallback
      // key's own monthly spend differs, so one compact sum replaces a full scope aggregation.
      const period = usagePeriodOf(now());
      const sum = await storage.sumUsage({
        orgId: input.orgId,
        period,
        funding: input.funding,
        credentialId: candidate.credential.id,
      });
      usage = {
        org: selection.usage.org,
        user: selection.usage.user,
        credential: sum.tokensTotal,
      };
    }
    assertLimitAdmission(
      evaluateLimitAdmission({
        limits,
        usage,
        ...(input.userId !== undefined ? { userId: input.userId } : {}),
        credentialId: candidate.credential.id,
        ...(input.runTokensUsed !== undefined ? { runTokensUsed: input.runTokensUsed } : {}),
        ...(input.upcomingTokens !== undefined ? { upcomingTokens: input.upcomingTokens } : {}),
      }),
    );
  }

  async function getEffectivePolicy(input: LlmScopeInput) {
    return selectionService().getEffectivePolicy(input);
  }

  async function getComposerEligibility(input: LlmScopeInput) {
    return selectionService().getComposerEligibility(input);
  }

  async function recordUsage(input: Parameters<typeof recordUsageRow>[1]): Promise<LlmUsageRowDto> {
    return recordUsageRow(storage, input, { now: now(), id: randomId() });
  }

  async function getUsageSummary(input: {
    orgId: string;
    period?: string;
    funding?: "platform" | "tenant";
    userId?: string;
    credentialId?: string;
    providerId?: string;
    model?: string;
    from?: Date;
    to?: Date;
    now?: Date;
  }): Promise<LlmUsageSummaryDto> {
    return summarizeUsage(storage, { ...input, now: input.now ?? now() });
  }

  async function listUsage(input: {
    orgId: string;
    period?: string;
    funding?: "platform" | "tenant";
    userId?: string;
    credentialId?: string;
    providerId?: string;
    model?: string;
    from?: Date;
    to?: Date;
    limit?: number;
  }): Promise<LlmUsageRowDto[]> {
    return listUsageRows(storage, { ...input, now: now() });
  }

  /**
   * One keyset page of usage rows (`createdAt DESC, id DESC`) with a query-bound opaque cursor.
   * The caller (HTTP) decodes/validates the cursor with the shared page codec against
   * `llmUsageFingerprint(...)`; the service encodes `nextCursor` from the last returned row.
   */
  async function listUsagePage(
    input: LlmUsageListInput,
    page: { limit: number; position: LlmUsageCursorPosition | null },
    options: { codec: CursorCodec; fingerprint: string },
  ): Promise<CursorPage<LlmUsageRowDto>> {
    return listUsagePageRows(storage, { ...input, now: input.now ?? now() }, page, options);
  }

  return {
    /** The service clock (injected in tests); the HTTP usage handler resolves its period once from it. */
    now: () => now(),
    // providers
    listProviders,
    createProvider,
    updateProvider,
    previewPlatformProviderSetup,
    createPlatformProviderSetup,
    createPlatformCredentialSetup,
    // credentials
    listCredentials,
    getCredential,
    createCredential,
    updateCredential,
    rotateCredential,
    setCredentialStatus,
    revokeCredential: (input: {
      scope: LlmScope;
      orgId: string | null;
      credentialId: string;
      reason?: string | null;
      actorId: string | null;
    }) => setCredentialStatus({ ...input, status: "revoked" }),
    testCredential,
    previewProviderModels,
    refreshModels,
    managePlatformProviderModels,
    requestModelRefresh,
    getModelRefreshAttempt,
    // models
    listModels,
    addManualModel,
    importFetchedModels,
    setModelAvailability,
    // policies
    getPlatformPolicy,
    setPlatformPolicy,
    getPlatformOrgPolicy,
    listPlatformOrgPolicies,
    setPlatformOrgPolicy,
    deletePlatformOrgPolicy,
    getOrgPolicy,
    setOrgPolicy,
    getOrgMemberPolicy,
    setOrgMemberPolicy,
    // selection / effective policy / usage
    resolveRunSelection,
    evaluateRunAdmission,
    assertRunAdmission,
    assertAttemptAdmission,
    getEffectivePolicy,
    getComposerEligibility,
    recordUsage,
    getUsageSummary,
    listUsage,
    listUsagePage,
    isLlmError,
  };
}

export type LlmService = ReturnType<typeof createLlmService>;
