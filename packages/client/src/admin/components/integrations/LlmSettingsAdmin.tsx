import { useActions, useStateValue } from "@json-render/react";
import { PERMISSIONS } from "@noname/auth";
import type {
  LlmCredentialDto,
  LlmModelDto,
  LlmOrgPolicyDto,
  LlmProviderDto,
} from "@noname/contracts";
import { LLM_PROVIDER_KINDS, LLM_PROVIDER_STATUSES, LLM_USAGE_SCOPES } from "@noname/contracts";
import { useEffect, useState } from "react";
import { useAdminRouteState, useAdminSession } from "../../../auth/admin-access";
import { sessionHasPermission } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type {
  LlmConsoleLoaded,
  LlmKeySummaryView,
  LlmMemberPolicyView,
  LlmModelPreviewView,
  LlmNotice,
  LlmTestResultView,
  LlmUsageView,
} from "../../../core/actions/llm";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { TabList } from "../shared/TabList";
import {
  availableModelChoices,
  credentialRemainingFromSummary,
  credentialStatusText,
  EMPTY_LIMIT_INPUTS,
  fillTemplate,
  formatCount,
  fundingText,
  hasAnyCap,
  isValidApiKey,
  type LimitInputs,
  limitInputsFrom,
  limitsFromInputs,
  modelCatalogueView,
  modelKey,
  modelRefLabel,
  modelSourceText,
  overrideStateText,
  parseAlertPercent,
  parseJsonObject,
  parseModelKey,
  providerKindText,
  providerModelChoices,
  providerNameFor,
  providerScopeText,
  providerStatusText,
  usageScopeText,
} from "./llm-admin-model";
import {
  BucketList,
  credentialOptionLabel,
  EffectivePathView,
  LimitsFields,
  limitsSummary,
  ModelPager,
  ModelPicker,
  ModelRefSelect,
  modelRefsKey,
  SELECT_CLASS,
  TEXTAREA_CLASS,
  usageBucketLabel,
} from "./llm-admin-widgets";

/**
 * Tenant AI console (LLM RFC §6.4/§8/§10), placed on three spec pages by its `surface` prop:
 *
 * - `models` (AI → Models): providers, BYOK credentials and the model catalogue as tabs. Inactive
 *   panels stay mounted (hidden) so a loaded list and an in-progress edit survive a tab switch.
 * - `tokens` (AI → Limits → Tokens & spend): organization, member and effective token/spend policy.
 * - `usage` (Observability → AI usage): the standalone usage report.
 *
 * Spec-driven: the component carries no copy and calls no API — every string is a flat label prop
 * from the layout seed and every request goes through catalog actions in `core/actions/llm.ts`.
 * Editable drafts are keyed by `loaded.loadedAt`, so a mutation reload re-seeds every form from
 * the server's answer. Key remaining comes from an unfiltered org-scope summary, never from the
 * filtered usage page.
 */

/** Flat label props, derived from the catalog schema (one source of truth for the prop names/types). */
export type LlmSettingsAdminLabels =
  import("@noname/catalog").AdminComponentProps<"LlmSettingsAdmin">;

const STATE = ADMIN_STATE.integrations.llm;

type Labels = LlmSettingsAdminLabels;

function noticeText(labels: Labels, notice: LlmNotice | null | undefined): string | null {
  if (!notice) return null;
  switch (notice.kind) {
    case "providerCreated":
      return labels.noticeProviderCreated;
    case "providerUpdated":
      return labels.noticeProviderUpdated;
    case "credentialCreated":
      return labels.noticeCredentialCreated;
    case "credentialUpdated":
      return labels.noticeCredentialUpdated;
    case "credentialRotated":
      return labels.noticeCredentialRotated;
    case "credentialDisabled":
      return labels.noticeCredentialDisabled;
    case "credentialEnabled":
      return labels.noticeCredentialEnabled;
    case "credentialRevoked":
      return labels.noticeCredentialRevoked;
    case "modelAdded":
      return labels.noticeModelAdded;
    case "modelsImported":
      return labels.noticeModelsImported;
    case "modelAvailabilityUpdated":
      return labels.noticeModelAvailabilityUpdated;
    case "policySaved":
      return labels.noticePolicySaved;
    case "memberPolicySaved":
      return labels.noticeMemberPolicySaved;
    case "modelsRefreshed":
      return fillTemplate(labels.noticeModelsRefreshedTemplate, {
        fetched: formatCount(notice.fetched),
      });
    case "modelsRefreshQueued":
      return labels.noticeModelsRefreshQueued;
    case "modelsRefreshReconciled":
      return labels.noticeModelsRefreshReconciled;
  }
}

function CredentialSelect({
  id,
  labels,
  credentials,
  providers,
  value,
  onChange,
  noneLabel,
  includeNone,
}: {
  id: string;
  labels: Labels;
  credentials: LlmCredentialDto[];
  providers: LlmProviderDto[];
  value: string;
  onChange: (next: string) => void;
  noneLabel: string;
  includeNone: boolean;
}) {
  return (
    <select
      id={id}
      className={SELECT_CLASS}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {includeNone ? <option value="">{noneLabel}</option> : null}
      {credentials.map((credential) => (
        <option key={credential.id} value={credential.id}>
          {credentialOptionLabel(labels, credential, providers)}
        </option>
      ))}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

function ProviderForm({
  labels,
  provider,
  onDone,
}: {
  labels: Labels;
  provider: LlmProviderDto | null;
  onDone: () => void;
}) {
  const catalog = useCatalogSubmit();
  const [name, setName] = useState(provider?.name ?? "");
  const [kind, setKind] = useState<string>(provider?.kind ?? "openai_compatible");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [status, setStatus] = useState<string>(provider?.status ?? "active");
  const [formError, setFormError] = useState<string | null>(null);
  const editing = provider !== null;
  const submit = () => {
    setFormError(null);
    if (!name.trim()) return;
    // An OpenAI-compatible provider is defined by its endpoint; refusing blank here avoids a
    // round trip just to show the server's invalid-baseUrl error.
    if (kind === "openai_compatible" && !baseUrl.trim()) {
      setFormError(labels.providerBaseUrlRequiredLabel);
      return;
    }
    if (provider) {
      const patch: Record<string, unknown> = { name: name.trim(), kind };
      if (status !== provider.status) patch.status = status;
      const clear: string[] = [];
      if (baseUrl.trim()) patch.baseUrl = baseUrl.trim();
      else clear.push("baseUrl");
      void catalog.submit({
        action: "updateLlmProvider",
        params: { providerId: provider.id, patch, ...(clear.length ? { clear } : {}) },
        onSuccess: onDone,
      });
      return;
    }
    void catalog.submit({
      action: "createLlmProvider",
      params: {
        name: name.trim(),
        kind,
        ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      },
      onSuccess: onDone,
    });
  };
  return (
    <form
      className="space-y-3 rounded-md border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {mergeCatalogError(catalog.error, formError) ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(catalog.error, formError)}</AlertDescription>
        </Alert>
      ) : null}
      <p className="text-sm font-medium">
        {editing ? labels.providerEditTitle : labels.providerCreateTitle}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="llm-provider-name">{labels.providerNameLabel}</Label>
          <Input
            id="llm-provider-name"
            value={name}
            placeholder={labels.providerNamePlaceholder}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="llm-provider-kind">{labels.providerKindLabel}</Label>
          <select
            id="llm-provider-kind"
            className={SELECT_CLASS}
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            {LLM_PROVIDER_KINDS.map((value) => (
              <option key={value} value={value}>
                {providerKindText(labels, value)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="llm-provider-baseurl">{labels.providerBaseUrlLabel}</Label>
          <Input
            id="llm-provider-baseurl"
            value={baseUrl}
            placeholder={labels.providerBaseUrlPlaceholder}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">{labels.providerBaseUrlHelper}</p>
        </div>
        {editing ? (
          <div className="space-y-1">
            <Label htmlFor="llm-provider-status">{labels.providerStatusLabel}</Label>
            <select
              id="llm-provider-status"
              className={SELECT_CLASS}
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              {LLM_PROVIDER_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {providerStatusText(labels, value)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={catalog.pending || !name.trim()}>
          {catalog.pending
            ? editing
              ? labels.providerSavingLabel
              : labels.providerCreatingLabel
            : editing
              ? labels.providerSaveLabel
              : labels.providerCreateLabel}
        </Button>
        {editing ? (
          <Button type="button" size="sm" variant="outline" onClick={onDone}>
            {labels.providerCancelLabel}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function ProvidersSection({
  labels,
  providers,
  credentials,
  effective,
  loadedAt,
}: {
  labels: Labels;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  effective: LlmConsoleLoaded["effective"];
  loadedAt: number;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  // "Active" is the only key lifecycle that can currently serve a run. Disabled/revoked keys still
  // mean a key exists, so the card says "Key attached but inactive" instead of "No key yet".
  const keyedProviderIds = new Set(credentials.map((credential) => credential.providerId));
  const activeKeyedProviderIds = new Set(
    credentials
      .filter((credential) => credential.status === "active")
      .map((credential) => credential.providerId),
  );
  const platformAllowedProviderIds = new Set([
    ...effective.platform.allowedModels.map((ref) => ref.providerId),
    ...(effective.platform.defaultModel ? [effective.platform.defaultModel.providerId] : []),
  ]);
  const platformAvailable = effective.platform.available;
  const defaultProviderId = platformAvailable
    ? (effective.platform.defaultModel?.providerId ?? null)
    : null;
  const platformProviders = providers
    .filter((provider) => provider.scope === "platform")
    .sort((left, right) => {
      const rank = (provider: LlmProviderDto) =>
        provider.id === defaultProviderId
          ? 0
          : platformAvailable && platformAllowedProviderIds.has(provider.id)
            ? 1
            : activeKeyedProviderIds.has(provider.id)
              ? 2
              : 3;
      return rank(left) - rank(right) || left.name.localeCompare(right.name);
    });
  const orgProviders = providers
    .filter((provider) => provider.scope === "org")
    .sort((left, right) => {
      const rank = (provider: LlmProviderDto) =>
        activeKeyedProviderIds.has(provider.id) ? 0 : keyedProviderIds.has(provider.id) ? 1 : 2;
      return rank(left) - rank(right) || left.name.localeCompare(right.name);
    });
  const renderProvider = (provider: LlmProviderDto) => (
    <li key={provider.id} className="rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{provider.name}</span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
              {providerKindText(labels, provider.kind)}
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
              {providerScopeText(labels, provider.scope)}
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
              {providerStatusText(labels, provider.status)}
            </span>
            {provider.scope === "platform" ? (
              <>
                {defaultProviderId === provider.id ? (
                  <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs">
                    {labels.providerPlatformDefaultLabel}
                  </span>
                ) : null}
                {platformAvailable && platformAllowedProviderIds.has(provider.id) ? (
                  <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs">
                    {labels.providerPlatformFundedLabel}
                  </span>
                ) : (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                    {labels.providerNoPlatformFundingLabel}
                  </span>
                )}
              </>
            ) : null}
            {activeKeyedProviderIds.has(provider.id) ? (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs">
                {labels.providerOwnKeyLabel}
              </span>
            ) : keyedProviderIds.has(provider.id) ? (
              <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                {labels.providerInactiveKeyLabel}
              </span>
            ) : provider.scope === "org" ? (
              <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                {labels.providerNoKeyLabel}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {provider.scope === "platform"
              ? labels.providerPlatformManagedLabel
              : (provider.baseUrl ?? labels.providerDefaultEndpointLabel)}
          </p>
        </div>
        {provider.scope === "org" ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setEditingId(provider.id)}
          >
            {labels.providerEditLabel}
          </Button>
        ) : null}
      </div>
      {editingId === provider.id && provider.scope === "org" ? (
        <div className="mt-3">
          <ProviderForm
            key={`${provider.id}:${loadedAt}`}
            labels={labels}
            provider={provider}
            onDone={() => setEditingId(null)}
          />
        </div>
      ) : null}
    </li>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.providersTitle}</CardTitle>
        <CardDescription>{labels.providersDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {providers.length === 0 ? (
          <p className="text-sm text-muted-foreground">{labels.providersEmptyLabel}</p>
        ) : (
          <div className="space-y-4">
            {platformProviders.length > 0 ? (
              <div className="space-y-2">
                <div>
                  <p className="text-sm font-medium">{labels.platformProvidersTitle}</p>
                  <p className="text-xs text-muted-foreground">{labels.platformProvidersHelper}</p>
                </div>
                <ul className="space-y-2">{platformProviders.map(renderProvider)}</ul>
              </div>
            ) : null}
            {orgProviders.length > 0 ? (
              <div className="space-y-2">
                <div>
                  <p className="text-sm font-medium">{labels.organizationProvidersTitle}</p>
                  <p className="text-xs text-muted-foreground">
                    {labels.organizationProvidersHelper}
                  </p>
                </div>
                <ul className="space-y-2">{orgProviders.map(renderProvider)}</ul>
              </div>
            ) : null}
          </div>
        )}
        <ProviderForm
          key={`new:${loadedAt}`}
          labels={labels}
          provider={null}
          onDone={() => undefined}
        />
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

function CredentialCreateForm({
  labels,
  providers,
  models,
}: {
  labels: Labels;
  providers: LlmProviderDto[];
  models: LlmModelDto[];
}) {
  const catalog = useCatalogSubmit();
  const preview = useStateValue(STATE.modelPreview) as LlmModelPreviewView | null | undefined;
  const [providerId, setProviderId] = useState("");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [defaultModelKey, setDefaultModelKey] = useState("");
  const [restrict, setRestrict] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [limits, setLimits] = useState<LimitInputs>(EMPTY_LIMIT_INPUTS);
  const [formError, setFormError] = useState<string | null>(null);
  // The key value the preview was fetched with: a later edit makes that preview stale even though
  // the server-side state still holds it. The key itself is never copied into state.
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const selectedProvider = providers.find((provider) => provider.id === providerId) ?? null;
  const providerCatalogue = models.filter((model) => model.providerId === providerId);
  const availableCatalogue = availableModelChoices(providerCatalogue);
  const availableCatalogueIds = new Set(availableCatalogue.map((model) => model.modelId));
  const unavailableCatalogueIds = new Set(
    providerCatalogue.filter((model) => !model.available).map((model) => model.modelId),
  );
  const previewValid = Boolean(
    selectedProvider &&
    preview &&
    preview.providerId === providerId &&
    previewKey !== null &&
    previewKey === apiKey.trim(),
  );
  const previewModels = previewValid && preview ? preview.models : [];
  // A live list does not override an administrator's disabled catalogue row: that row is enabled
  // from the Models tab, not silently re-enabled by selecting it here.
  const freshPreviewModels = previewModels.filter(
    (model) => !unavailableCatalogueIds.has(model.modelId),
  );
  // A platform provider's catalogue belongs to the platform, so only its available catalogue rows
  // can be allowed. An organization provider may also pick a model the draft key just reported;
  // selected fetched models not in the catalogue are added before the credential is created.
  const selectableModels = selectedProvider
    ? selectedProvider.scope === "org"
      ? providerModelChoices(providerId, availableCatalogue, freshPreviewModels)
      : availableCatalogue
    : [];
  const fetchModels = () => {
    if (!providerId || !isValidApiKey(apiKey)) return;
    // Any earlier preview is now questionable: a failed re-fetch must not leave its old model list
    // and selections active under the new attempt.
    setPreviewKey(null);
    setDefaultModelKey("");
    setSelected([]);
    void catalog.submit({
      action: "previewLlmProviderModels",
      params: { providerId, apiKey: apiKey.trim() },
      onSuccess: () => setPreviewKey(apiKey.trim()),
    });
  };
  const submit = () => {
    setFormError(null);
    if (!isValidApiKey(apiKey)) {
      setFormError(labels.credentialApiKeyInvalidLabel);
      return;
    }
    const parsed = limitsFromInputs(limits);
    if (!parsed.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const defaultModel = defaultModelKey ? parseModelKey(defaultModelKey) : null;
    const selectedRefs = restrict
      ? selected.flatMap((key) => {
          const ref = parseModelKey(key);
          return ref ? [ref] : [];
        })
      : [];
    const chosenRefs = [...selectedRefs, ...(defaultModel ? [defaultModel] : [])];
    const previewById = new Map(freshPreviewModels.map((model) => [model.modelId, model]));
    // Only a fetched preview proves the provider's model endpoint works, and only an
    // organization-owned catalogue may gain rows. Add the chosen preview models that are not
    // available catalogue rows before creating the credential, so its allowlist/default resolve
    // and a failed add leaves no active key behind.
    const importModels =
      selectedProvider?.scope === "org" && previewValid
        ? [
            ...new Map(
              chosenRefs
                .filter(
                  (ref) =>
                    ref.providerId === providerId &&
                    !availableCatalogueIds.has(ref.modelId) &&
                    previewById.has(ref.modelId),
                )
                .map((ref) => [
                  ref.modelId,
                  {
                    modelId: ref.modelId,
                    displayName: previewById.get(ref.modelId)?.displayName ?? null,
                  },
                ]),
            ).values(),
          ]
        : [];
    void catalog.submit({
      action: "createLlmCredential",
      params: {
        providerId,
        label: label.trim(),
        apiKey: apiKey.trim(),
        ...(importModels.length > 0 ? { importModels } : {}),
        ...(defaultModel ? { defaultModel } : {}),
        ...(restrict ? { modelAllowlist: selected.map(parseModelKey).filter(Boolean) } : {}),
        ...(hasAnyCap(limits) ? { limits: parsed.value } : {}),
      },
      onSuccess: () => {
        setApiKey("");
        setLabel("");
        setDefaultModelKey("");
        setRestrict(false);
        setSelected([]);
        setLimits(EMPTY_LIMIT_INPUTS);
        setPreviewKey(null);
      },
    });
  };
  return (
    <form
      className="space-y-3 rounded-md border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {mergeCatalogError(catalog.error, formError) ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(catalog.error, formError)}</AlertDescription>
        </Alert>
      ) : null}
      <p className="text-sm font-medium">{labels.credentialCreateTitle}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="llm-credential-create-provider">{labels.credentialProviderLabel}</Label>
          <select
            id="llm-credential-create-provider"
            className={SELECT_CLASS}
            value={providerId}
            onChange={(event) => {
              setProviderId(event.target.value);
              setPreviewKey(null);
              setDefaultModelKey("");
              setSelected([]);
            }}
          >
            <option value="">{labels.credentialProviderPlaceholder}</option>
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {`${provider.name} · ${providerScopeText(labels, provider.scope)}`}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="llm-credential-create-label">{labels.credentialLabelLabel}</Label>
          <Input
            id="llm-credential-create-label"
            value={label}
            placeholder={labels.credentialLabelPlaceholder}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="llm-credential-create-api-key">{labels.credentialApiKeyLabel}</Label>
          <Input
            id="llm-credential-create-api-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            placeholder={labels.credentialApiKeyPlaceholder}
            onChange={(event) => {
              setApiKey(event.target.value);
              // A different key means the preview no longer describes this credential: clear the
              // fetched choices so a ref from the old fetch cannot be submitted.
              setPreviewKey(null);
              setDefaultModelKey("");
              setSelected([]);
            }}
          />
          <p className="text-xs text-muted-foreground">{labels.credentialApiKeyHelper}</p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={catalog.pending || !providerId || !isValidApiKey(apiKey)}
              onClick={fetchModels}
            >
              {catalog.pending
                ? labels.credentialFetchingModelsLabel
                : labels.credentialFetchModelsLabel}
            </Button>
            {selectedProvider?.scope === "platform" ? (
              <span className="text-xs text-muted-foreground">
                {labels.credentialModelPreviewPlatformHint}
              </span>
            ) : null}
          </div>
          {previewValid && preview ? (
            <div className="space-y-1 rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
              <p>
                {preview.credentialVerified
                  ? fillTemplate(labels.credentialTestOkTemplate, {
                      count: formatCount(previewModels.length),
                      latency: formatCount(preview.latencyMs),
                    })
                  : fillTemplate(labels.credentialModelsListedUnverifiedTemplate, {
                      count: formatCount(previewModels.length),
                      latency: formatCount(preview.latencyMs),
                    })}
              </p>
              {selectedProvider?.scope === "org" ? (
                <p>{labels.credentialModelPreviewHint}</p>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="space-y-1">
          <Label>{labels.credentialDefaultModelLabel}</Label>
          <ModelRefSelect
            id="llm-credential-create-default-model"
            labels={labels}
            models={selectableModels}
            providers={providers}
            value={defaultModelKey}
            onChange={setDefaultModelKey}
            noneLabel={labels.credentialDefaultModelNoneLabel}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.credentialLimitsLabel}</Label>
          <LimitsFields
            idPrefix="llm-credential-create"
            labels={labels}
            inputs={limits}
            onChange={setLimits}
          />
        </div>
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            id="llm-credential-create-restrict"
            type="checkbox"
            checked={restrict}
            onChange={(event) => setRestrict(event.target.checked)}
          />
          <span>{labels.credentialAllowlistRestrictLabel}</span>
        </label>
        <p className="text-xs text-muted-foreground">{labels.credentialAllowlistHelper}</p>
        {restrict ? (
          <ModelPicker
            key={`credential-picker:${providerId}`}
            labels={labels}
            models={selectableModels}
            providers={providers}
            selected={selected}
            onChange={setSelected}
          />
        ) : null}
      </div>
      <Button
        type="submit"
        size="sm"
        disabled={catalog.pending || !providerId || !label.trim() || !isValidApiKey(apiKey)}
      >
        {catalog.pending ? labels.credentialCreatingLabel : labels.credentialCreateLabel}
      </Button>
    </form>
  );
}

function CredentialCard({
  labels,
  credential,
  policy,
  keySummary,
  models,
  providers,
  orgMonthlyCap,
  loadedAt,
}: {
  labels: Labels;
  credential: LlmCredentialDto;
  policy: LlmOrgPolicyDto;
  /** Unfiltered org-scope summary; never the filtered usage page. */
  keySummary: LlmKeySummaryView | null | undefined;
  models: LlmModelDto[];
  providers: LlmProviderDto[];
  orgMonthlyCap: number | null | undefined;
  loadedAt: number;
}) {
  const catalog = useCatalogSubmit();
  const actions = useActions();
  const [editing, setEditing] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [label, setLabel] = useState(credential.label);
  const [defaultModelKey, setDefaultModelKey] = useState(
    credential.defaultModel ? modelKey(credential.defaultModel) : "",
  );
  const [restrict, setRestrict] = useState(credential.modelAllowlist !== null);
  const [selected, setSelected] = useState<string[]>(modelRefsKey(credential.modelAllowlist ?? []));
  const [limits, setLimits] = useState<LimitInputs>(limitInputsFrom(credential.limits));
  const [apiKey, setApiKey] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const testResult = useStateValue(STATE.testResult) as LlmTestResultView | null | undefined;
  const remaining = credentialRemainingFromSummary(
    credential,
    orgMonthlyCap,
    keySummary?.summary ?? null,
  );
  const isDefault = policy.defaultCredentialId === credential.id;
  const isProviderDefault =
    policy.defaultCredentialPerProvider[credential.providerId] === credential.id;
  const revoked = credential.status === "revoked";
  // D-041: every picker/default offers only available catalogue rows; a stored ref that is no
  // longer offered stays visible/selected in the widget and can be unchecked, never dropped.
  // A key belongs to one provider: its default model and allowlist are provider-scoped.
  const selectableModels = availableModelChoices(
    models.filter((model) => model.providerId === credential.providerId),
  );

  const save = () => {
    setFormError(null);
    const parsed = limitsFromInputs(limits);
    if (!parsed.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const defaultModel = defaultModelKey ? parseModelKey(defaultModelKey) : null;
    const clear: string[] = [];
    if (!defaultModel) clear.push("defaultModel");
    if (!restrict) clear.push("modelAllowlist");
    void catalog.submit({
      action: "updateLlmCredential",
      params: {
        credentialId: credential.id,
        patch: {
          label: label.trim(),
          limits: parsed.value,
          ...(defaultModel ? { defaultModel } : {}),
          ...(restrict ? { modelAllowlist: selected.map(parseModelKey).filter(Boolean) } : {}),
        },
        ...(clear.length ? { clear } : {}),
      },
      onSuccess: () => setEditing(false),
    });
  };
  return (
    <li className="space-y-3 rounded-md border p-3 text-sm">
      {mergeCatalogError(catalog.error, formError) ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(catalog.error, formError)}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{credential.label}</span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
              {providerNameFor(credential.providerId, providers)}
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
              {fundingText(labels, credential.funding)}
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
              {credentialStatusText(labels, credential.status)}
            </span>
            {isDefault ? (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs">
                {labels.credentialDefaultBadgeLabel}
              </span>
            ) : null}
            {isProviderDefault ? (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs">
                {labels.credentialProviderDefaultBadgeLabel}
              </span>
            ) : null}
            {credential.last4 ? (
              <span className="text-xs text-muted-foreground">
                {fillTemplate(labels.credentialLast4Template, { last4: credential.last4 })}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {labels.credentialLimitsLabel}: {limitsSummary(labels, credential.limits)}
          </p>
          <p className="text-xs text-muted-foreground">
            {labels.credentialRemainingLabel}:{" "}
            {remaining.kind === "unlimited"
              ? labels.credentialUnlimitedRemainingLabel
              : remaining.kind === "unknown"
                ? labels.credentialUnknownRemainingLabel
                : fillTemplate(labels.credentialRemainingTemplate, {
                    remaining: formatCount(remaining.tokens),
                  })}
          </p>
          {credential.defaultModel ? (
            <p className="text-xs text-muted-foreground">
              {labels.credentialDefaultModelLabel}:{" "}
              {modelRefLabel(labels.modelOptionTemplate, credential.defaultModel, providers)}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {!revoked ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={catalog.pending}
                onClick={() =>
                  void catalog.run(async () => {
                    await actions.execute({
                      action: "testLlmCredential",
                      params: { credentialId: credential.id },
                    });
                  })
                }
              >
                {catalog.pending ? labels.credentialTestingLabel : labels.credentialTestLabel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={catalog.pending}
                onClick={() =>
                  void catalog.submit({
                    action: "refreshLlmCredentialModels",
                    params: { credentialId: credential.id },
                  })
                }
              >
                {catalog.pending
                  ? labels.credentialRefreshingLabel
                  : labels.credentialRefreshModelsLabel}
              </Button>
            </>
          ) : null}
          {credential.status === "active" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={catalog.pending}
              onClick={() =>
                void catalog.submit({
                  action: "disableLlmCredential",
                  params: { credentialId: credential.id },
                })
              }
            >
              {labels.credentialDisableLabel}
            </Button>
          ) : null}
          {credential.status === "disabled" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={catalog.pending}
              onClick={() =>
                void catalog.submit({
                  action: "enableLlmCredential",
                  params: { credentialId: credential.id },
                })
              }
            >
              {labels.credentialEnableLabel}
            </Button>
          ) : null}
          {!revoked ? (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={catalog.pending}
              onClick={() => {
                if (window.confirm(labels.credentialRevokeConfirmLabel)) {
                  void catalog.submit({
                    action: "revokeLlmCredential",
                    params: { credentialId: credential.id },
                  });
                }
              }}
            >
              {labels.credentialRevokeLabel}
            </Button>
          ) : null}
          {!revoked ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEditing((value) => !value);
                  setFormError(null);
                }}
              >
                {editing ? labels.credentialCancelLabel : labels.credentialEditLabel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setRotating((value) => !value);
                  setApiKey("");
                }}
              >
                {labels.credentialRotateLabel}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {testResult && testResult.credentialId === credential.id ? (
        <Alert variant={testResult.ok ? "default" : "destructive"}>
          <AlertDescription>
            {testResult.ok
              ? testResult.credentialVerified
                ? fillTemplate(labels.credentialTestOkTemplate, {
                    count: formatCount(testResult.modelCount),
                    latency: formatCount(testResult.latencyMs ?? 0),
                  })
                : fillTemplate(labels.credentialModelsListedUnverifiedTemplate, {
                    count: formatCount(testResult.modelCount),
                    latency: formatCount(testResult.latencyMs ?? 0),
                  })
              : fillTemplate(labels.credentialTestFailedTemplate, {
                  error: testResult.error ?? "",
                })}
          </AlertDescription>
        </Alert>
      ) : null}

      {editing && !revoked ? (
        <div key={`edit:${credential.id}:${loadedAt}`} className="space-y-3 rounded-md border p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>{labels.credentialLabelLabel}</Label>
              <Input value={label} onChange={(event) => setLabel(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>{labels.credentialDefaultModelLabel}</Label>
              <ModelRefSelect
                id={`llm-credential-default-model-${credential.id}`}
                labels={labels}
                models={selectableModels}
                providers={providers}
                value={defaultModelKey}
                onChange={setDefaultModelKey}
                noneLabel={labels.credentialDefaultModelNoneLabel}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label>{labels.credentialLimitsLabel}</Label>
            <LimitsFields
              idPrefix={`llm-credential-${credential.id}`}
              labels={labels}
              inputs={limits}
              onChange={setLimits}
            />
          </div>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={restrict}
                onChange={(event) => setRestrict(event.target.checked)}
              />
              <span>{labels.credentialAllowlistRestrictLabel}</span>
            </label>
            <p className="text-xs text-muted-foreground">{labels.credentialAllowlistHelper}</p>
            {restrict ? (
              <ModelPicker
                labels={labels}
                models={selectableModels}
                providers={providers}
                selected={selected}
                onChange={setSelected}
              />
            ) : null}
          </div>
          <Button
            type="button"
            size="sm"
            disabled={catalog.pending || !label.trim()}
            onClick={save}
          >
            {catalog.pending ? labels.credentialSavingLabel : labels.credentialSaveLabel}
          </Button>
        </div>
      ) : null}

      {rotating && !revoked ? (
        <div
          key={`rotate:${credential.id}:${loadedAt}`}
          className="space-y-2 rounded-md border p-3"
        >
          <Label>{labels.credentialRotateKeyLabel}</Label>
          <Input
            type="password"
            autoComplete="off"
            value={apiKey}
            placeholder={labels.credentialRotateKeyPlaceholder}
            onChange={(event) => setApiKey(event.target.value)}
          />
          <Button
            type="button"
            size="sm"
            disabled={catalog.pending || !isValidApiKey(apiKey)}
            onClick={() =>
              void catalog.submit({
                action: "rotateLlmCredential",
                params: { credentialId: credential.id, apiKey: apiKey.trim() },
                onSuccess: () => {
                  setApiKey("");
                  setRotating(false);
                },
              })
            }
          >
            {catalog.pending ? labels.credentialSavingLabel : labels.credentialRotateSubmitLabel}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function CredentialsSection({
  labels,
  providers,
  credentials,
  models,
  policy,
  keySummary,
  keySummaryError,
  loadedAt,
}: {
  labels: Labels;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
  policy: LlmOrgPolicyDto;
  keySummary: LlmKeySummaryView | null | undefined;
  keySummaryError: string | null | undefined;
  loadedAt: number;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.credentialsTitle}</CardTitle>
        <CardDescription>{labels.credentialsDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {keySummaryError ? (
          <Alert>
            <AlertDescription>
              {fillTemplate(labels.credentialRemainingUnavailableTemplate, {
                error: keySummaryError,
              })}
            </AlertDescription>
          </Alert>
        ) : null}
        {credentials.length === 0 ? (
          <p className="text-sm text-muted-foreground">{labels.credentialsEmptyLabel}</p>
        ) : (
          <ul className="space-y-3">
            {credentials.map((credential) => (
              <CredentialCard
                key={`${credential.id}:${loadedAt}`}
                labels={labels}
                credential={credential}
                policy={policy}
                keySummary={keySummary}
                models={models}
                providers={providers}
                orgMonthlyCap={policy.limits.monthlyTokens ?? null}
                loadedAt={loadedAt}
              />
            ))}
          </ul>
        )}
        {providers.length > 0 ? (
          <CredentialCreateForm
            key={`create:${loadedAt}`}
            labels={labels}
            providers={providers}
            models={models}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

function ModelsSection({
  labels,
  providers,
  models,
  loadedAt,
}: {
  labels: Labels;
  providers: LlmProviderDto[];
  models: LlmModelDto[];
  loadedAt: number;
}) {
  const catalog = useCatalogSubmit();
  const [providerId, setProviderId] = useState("");
  const [modelId, setModelId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [search, setSearch] = useState("");
  const [providerFilter, setProviderFilter] = useState("");
  const [page, setPage] = useState(0);
  const orgProviders = providers.filter((provider) => provider.scope === "org");
  const orgProviderIds = new Set(orgProviders.map((provider) => provider.id));
  // D-042: one shared catalogue view (search on model id/display name/provider, provider filter reset
  // when its option vanishes, 25 rows/page) for the tenant and platform Models tables.
  const view = modelCatalogueView(models, providers, {
    search,
    providerFilter,
    page,
  });
  const providersWithModels = view.providersWithModels;
  // If a reload removes the selected provider's last model, the old filter must not keep hiding
  // the whole table behind a select that already displays "All providers".
  useEffect(() => {
    if (view.providerFilter !== providerFilter) setProviderFilter(view.providerFilter);
  }, [view.providerFilter, providerFilter]);
  const submit = () => {
    void catalog.submit({
      action: "addLlmModel",
      params: {
        providerId,
        modelId: modelId.trim(),
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
      },
      onSuccess: () => {
        setModelId("");
        setDisplayName("");
      },
    });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.modelsTitle}</CardTitle>
        <CardDescription>{labels.modelsDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {catalog.error ? (
          <Alert variant="destructive">
            <AlertDescription>{catalog.error}</AlertDescription>
          </Alert>
        ) : null}
        {models.length === 0 ? (
          <p className="text-sm text-muted-foreground">{labels.modelsEmptyLabel}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={labels.modelSearchPlaceholder}
                placeholder={labels.modelSearchPlaceholder}
                value={search}
                className="h-8 max-w-xs"
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(0);
                }}
              />
              <select
                aria-label={labels.modelProviderLabel}
                className={`${SELECT_CLASS} max-w-xs`}
                value={view.providerFilter}
                onChange={(event) => {
                  setProviderFilter(event.target.value);
                  setPage(0);
                }}
              >
                <option value="">{labels.modelFilterAllProvidersLabel}</option>
                {providersWithModels.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name}
                  </option>
                ))}
              </select>
            </div>
            {view.filtered.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.modelsNoMatchesLabel}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-1 pr-2">{labels.modelProviderLabel}</th>
                      <th className="py-1 pr-2">{labels.modelIdLabel}</th>
                      <th className="py-1 pr-2">{labels.modelDisplayNameLabel}</th>
                      <th className="py-1 pr-2">{labels.modelSourceLabel}</th>
                      <th className="py-1 pr-2">{labels.modelAvailabilityLabel}</th>
                      <th className="py-1" />
                    </tr>
                  </thead>
                  <tbody>
                    {view.visible.map((model) => {
                      const orgOwned = orgProviderIds.has(model.providerId);
                      return (
                        <tr key={model.id} className="border-b">
                          <td className="py-1 pr-2">
                            {providerNameFor(model.providerId, providers)}
                          </td>
                          <td className="py-1 pr-2 font-mono text-xs">{model.modelId}</td>
                          <td className="py-1 pr-2">{model.displayName ?? ""}</td>
                          <td className="py-1 pr-2">{modelSourceText(labels, model.source)}</td>
                          <td className="py-1 pr-2">
                            {model.available
                              ? labels.modelAvailableLabel
                              : labels.modelUnavailableLabel}
                          </td>
                          <td className="py-1 text-right">
                            {orgOwned ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={catalog.pending}
                                onClick={() =>
                                  void catalog.submit({
                                    action: "setLlmModelAvailability",
                                    params: {
                                      providerId: model.providerId,
                                      modelId: model.modelId,
                                      available: !model.available,
                                    },
                                  })
                                }
                              >
                                {model.available
                                  ? labels.modelDisableLabel
                                  : labels.modelEnableLabel}
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                {labels.modelPlatformReadOnlyLabel}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <ModelPager
              labels={labels}
              page={view.page}
              pageCount={view.pageCount}
              onPage={setPage}
            />
          </>
        )}
        {orgProviders.length > 0 ? (
          <form
            key={`model-add:${loadedAt}`}
            className="space-y-3 rounded-md border p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!providerId || !modelId.trim()) return;
              submit();
            }}
          >
            <p className="text-sm font-medium">{labels.modelAddTitle}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label>{labels.modelProviderLabel}</Label>
                <select
                  className={SELECT_CLASS}
                  value={providerId}
                  onChange={(event) => setProviderId(event.target.value)}
                >
                  <option value="">{labels.modelProviderPlaceholder}</option>
                  {orgProviders.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label>{labels.modelIdLabel}</Label>
                <Input
                  value={modelId}
                  placeholder={labels.modelIdPlaceholder}
                  onChange={(event) => setModelId(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{labels.modelDisplayNameLabel}</Label>
                <Input
                  value={displayName}
                  placeholder={labels.modelDisplayNamePlaceholder}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </div>
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={catalog.pending || !providerId || !modelId.trim()}
            >
              {catalog.pending ? labels.modelAddingLabel : labels.modelAddLabel}
            </Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Org policy
// ---------------------------------------------------------------------------

function PolicyForm({
  labels,
  policy,
  providers,
  credentials,
  models,
}: {
  labels: Labels;
  policy: LlmOrgPolicyDto;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
}) {
  const catalog = useCatalogSubmit();
  const [allowFallback, setAllowFallback] = useState(policy.allowPlatformFallback);
  const [defaultModelKey, setDefaultModelKey] = useState(
    policy.defaultModel ? modelKey(policy.defaultModel) : "",
  );
  const [defaultCredentialId, setDefaultCredentialId] = useState(policy.defaultCredentialId ?? "");
  const [restrict, setRestrict] = useState(policy.allowedModels !== null);
  const [selectedModels, setSelectedModels] = useState<string[]>(
    modelRefsKey(policy.allowedModels ?? []),
  );
  const [perProvider, setPerProvider] = useState<Record<string, string>>(
    policy.defaultCredentialPerProvider ?? {},
  );
  const [limits, setLimits] = useState<LimitInputs>(limitInputsFrom(policy.limits));
  const [userDefaults, setUserDefaults] = useState<LimitInputs>(
    limitInputsFrom(policy.userDefaults),
  );
  const [alertPercent, setAlertPercent] = useState(
    policy.alertThresholds?.monthlyTokensPercent == null
      ? ""
      : String(policy.alertThresholds.monthlyTokensPercent),
  );
  const [agentOverrides, setAgentOverrides] = useState(
    JSON.stringify(policy.agentTypeOverrides ?? {}, null, 2),
  );
  const [channelOverrides, setChannelOverrides] = useState(
    JSON.stringify(policy.channelOverrides ?? {}, null, 2),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const selectableModels = availableModelChoices(models);
  // A default-credential pin can name a BYOK key on any visible provider (org providers and a
  // platform provider the org brought its own key for), so those rows are editable too.
  const perProviderProviders = providers.filter(
    (provider) =>
      provider.scope === "org" ||
      credentials.some((credential) => credential.providerId === provider.id),
  );

  const save = () => {
    setFormError(null);
    const parsedLimits = limitsFromInputs(limits);
    const parsedUserDefaults = limitsFromInputs(userDefaults);
    if (!parsedLimits.ok || !parsedUserDefaults.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const parsedAgent = parseJsonObject(agentOverrides);
    const parsedChannel = parseJsonObject(channelOverrides);
    if (!parsedAgent.ok || !parsedChannel.ok) {
      setFormError(labels.policyInvalidJsonLabel);
      return;
    }
    const parsedAlert = parseAlertPercent(alertPercent);
    if (!parsedAlert.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const alert = parsedAlert.value;
    const defaultModel = defaultModelKey ? parseModelKey(defaultModelKey) : null;
    const perProviderMap: Record<string, string | null> = {};
    for (const provider of perProviderProviders) {
      perProviderMap[provider.id] = perProvider[provider.id] || null;
    }
    const clear: string[] = [];
    if (!defaultModel) clear.push("defaultModel");
    if (!defaultCredentialId) clear.push("defaultCredentialId");
    if (!restrict) clear.push("allowedModels");
    if (alert === null) clear.push("alertThresholds");
    const patch: Record<string, unknown> = {
      allowPlatformFallback: allowFallback,
      limits: parsedLimits.value,
      userDefaults: parsedUserDefaults.value,
      defaultCredentialPerProvider: perProviderMap,
      ...(defaultModel ? { defaultModel } : {}),
      ...(defaultCredentialId ? { defaultCredentialId } : {}),
      ...(restrict ? { allowedModels: selectedModels.map(parseModelKey).filter(Boolean) } : {}),
      ...(alert === null ? {} : { alertThresholds: { monthlyTokensPercent: alert } }),
      ...(Object.keys(parsedAgent.value).length > 0
        ? { agentTypeOverrides: parsedAgent.value }
        : {}),
      ...(Object.keys(parsedChannel.value).length > 0
        ? { channelOverrides: parsedChannel.value }
        : {}),
    };
    void catalog.submit({
      action: "saveLlmOrgPolicy",
      params: { patch, ...(clear.length ? { clear } : {}) },
    });
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {mergeCatalogError(catalog.error, formError) ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(catalog.error, formError)}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex items-start gap-2">
        <input
          id="llm-allow-fallback"
          type="checkbox"
          className="mt-1"
          checked={allowFallback}
          onChange={(event) => setAllowFallback(event.target.checked)}
        />
        <div>
          <Label htmlFor="llm-allow-fallback">{labels.policyAllowFallbackLabel}</Label>
          <p className="text-xs text-muted-foreground">{labels.policyAllowFallbackHelper}</p>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label>{labels.policyDefaultModelLabel}</Label>
          <ModelRefSelect
            id="llm-policy-default-model"
            labels={labels}
            models={selectableModels}
            providers={providers}
            value={defaultModelKey}
            onChange={setDefaultModelKey}
            noneLabel={labels.policyDefaultModelNoneLabel}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.policyDefaultCredentialLabel}</Label>
          <CredentialSelect
            id="llm-policy-default-credential"
            labels={labels}
            credentials={credentials}
            providers={providers}
            value={defaultCredentialId}
            onChange={setDefaultCredentialId}
            noneLabel={labels.policyDefaultCredentialNoneLabel}
            includeNone
          />
        </div>
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            id="llm-policy-restrict-models"
            type="checkbox"
            checked={restrict}
            onChange={(event) => setRestrict(event.target.checked)}
          />
          <span>{labels.policyAllowedModelsRestrictLabel}</span>
        </label>
        <p className="text-xs text-muted-foreground">{labels.policyAllowedModelsHelper}</p>
        {restrict ? (
          <ModelPicker
            labels={labels}
            models={selectableModels}
            providers={providers}
            selected={selectedModels}
            onChange={setSelectedModels}
          />
        ) : null}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">{labels.policyDefaultCredentialPerProviderLabel}</p>
        <p className="text-xs text-muted-foreground">
          {labels.policyDefaultCredentialPerProviderHelper}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {perProviderProviders.map((provider) => (
            <div key={provider.id} className="space-y-1">
              <Label>{`${provider.name} · ${providerScopeText(labels, provider.scope)}`}</Label>
              <CredentialSelect
                id={`llm-policy-provider-${provider.id}`}
                labels={labels}
                credentials={credentials.filter((entry) => entry.providerId === provider.id)}
                providers={providers}
                value={perProvider[provider.id] ?? ""}
                onChange={(next) =>
                  setPerProvider((current) => ({ ...current, [provider.id]: next }))
                }
                noneLabel={labels.policyDefaultCredentialNoneLabel}
                includeNone
              />
            </div>
          ))}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <p className="text-sm font-medium">{labels.policyLimitsLabel}</p>
          <LimitsFields
            idPrefix="llm-policy-limits"
            labels={labels}
            inputs={limits}
            onChange={setLimits}
          />
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">{labels.policyUserDefaultsLabel}</p>
          <LimitsFields
            idPrefix="llm-policy-user-defaults"
            labels={labels}
            inputs={userDefaults}
            onChange={setUserDefaults}
          />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="llm-alert-threshold">{labels.policyAlertThresholdsLabel}</Label>
        <Input
          id="llm-alert-threshold"
          inputMode="numeric"
          className="max-w-xs"
          value={alertPercent}
          placeholder={labels.policyAlertThresholdPlaceholder}
          onChange={(event) => setAlertPercent(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">{labels.policyAlertThresholdsHelper}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="llm-agent-overrides">{labels.policyAgentTypeOverridesLabel}</Label>
          <textarea
            id="llm-agent-overrides"
            className={TEXTAREA_CLASS}
            value={agentOverrides}
            onChange={(event) => setAgentOverrides(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="llm-channel-overrides">{labels.policyChannelOverridesLabel}</Label>
          <textarea
            id="llm-channel-overrides"
            className={TEXTAREA_CLASS}
            value={channelOverrides}
            onChange={(event) => setChannelOverrides(event.target.value)}
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{labels.policyOverridesHelper}</p>
      <Button type="submit" size="sm" disabled={catalog.pending}>
        {catalog.pending ? labels.policySavingLabel : labels.policySaveLabel}
      </Button>
    </form>
  );
}

function PolicySection({
  labels,
  policy,
  providers,
  credentials,
  models,
  canManagePolicy,
  loadedAt,
}: {
  labels: Labels;
  policy: LlmOrgPolicyDto;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
  /** Policy writes need `agent:manage` or `auth:manage` (L2 split); reads are wider. */
  canManagePolicy: boolean;
  loadedAt: number;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.policyTitle}</CardTitle>
        <CardDescription>{labels.policyDescription}</CardDescription>
      </CardHeader>
      <CardContent>
        {!canManagePolicy ? (
          <p className="mb-3 text-sm text-muted-foreground">{labels.policyReadOnlyLabel}</p>
        ) : null}
        <fieldset disabled={!canManagePolicy} className="contents min-w-0 border-0 p-0">
          <PolicyForm
            key={loadedAt}
            labels={labels}
            policy={policy}
            providers={providers}
            credentials={credentials}
            models={models}
          />
        </fieldset>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Member policy
// ---------------------------------------------------------------------------

function MemberPolicyForm({
  labels,
  userId,
  memberPolicy,
  providers,
  credentials,
  models,
}: {
  labels: Labels;
  userId: string;
  memberPolicy: LlmMemberPolicyView;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
}) {
  const catalog = useCatalogSubmit();
  const policy = memberPolicy.policy;
  const [limits, setLimits] = useState<LimitInputs>(limitInputsFrom(policy?.limits));
  const [restrict, setRestrict] = useState(policy?.allowedModels != null);
  const [selectedModels, setSelectedModels] = useState<string[]>(
    modelRefsKey(policy?.allowedModels ?? []),
  );
  const [defaultModelKey, setDefaultModelKey] = useState(
    policy?.defaultModel ? modelKey(policy.defaultModel) : "",
  );
  const [defaultCredentialId, setDefaultCredentialId] = useState(policy?.defaultCredentialId ?? "");
  const [formError, setFormError] = useState<string | null>(null);
  const selectableModels = availableModelChoices(models);

  const save = () => {
    setFormError(null);
    const parsed = limitsFromInputs(limits);
    if (!parsed.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const defaultModel = defaultModelKey ? parseModelKey(defaultModelKey) : null;
    const clear: string[] = [];
    if (!defaultModel) clear.push("defaultModel");
    if (!defaultCredentialId) clear.push("defaultCredentialId");
    if (!restrict) clear.push("allowedModels");
    const patch: Record<string, unknown> = {
      limits: parsed.value,
      ...(defaultModel ? { defaultModel } : {}),
      ...(defaultCredentialId ? { defaultCredentialId } : {}),
      ...(restrict ? { allowedModels: selectedModels.map(parseModelKey).filter(Boolean) } : {}),
    };
    void catalog.submit({
      action: "saveLlmMemberPolicy",
      params: { userId, patch, ...(clear.length ? { clear } : {}) },
    });
  };

  return (
    <form
      className="space-y-3 rounded-md border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {mergeCatalogError(catalog.error, formError) ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(catalog.error, formError)}</AlertDescription>
        </Alert>
      ) : null}
      <p className="text-xs text-muted-foreground">{labels.memberHintLabel}</p>
      {policy === null ? (
        <p className="text-sm text-muted-foreground">{labels.memberNoPolicyLabel}</p>
      ) : null}
      <div className="space-y-1">
        <p className="text-sm font-medium">{labels.memberLimitsLabel}</p>
        <LimitsFields
          idPrefix={`llm-member-${userId}`}
          labels={labels}
          inputs={limits}
          onChange={setLimits}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label>{labels.memberDefaultModelLabel}</Label>
          <ModelRefSelect
            id={`llm-member-default-model-${userId}`}
            labels={labels}
            models={selectableModels}
            providers={providers}
            value={defaultModelKey}
            onChange={setDefaultModelKey}
            noneLabel={labels.memberDefaultModelNoneLabel}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.memberDefaultCredentialLabel}</Label>
          <CredentialSelect
            id={`llm-member-default-credential-${userId}`}
            labels={labels}
            credentials={credentials}
            providers={providers}
            value={defaultCredentialId}
            onChange={setDefaultCredentialId}
            noneLabel={labels.memberDefaultCredentialNoneLabel}
            includeNone
          />
        </div>
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={restrict}
            onChange={(event) => setRestrict(event.target.checked)}
          />
          <span>{labels.memberAllowedModelsRestrictLabel}</span>
        </label>
        {restrict ? (
          <ModelPicker
            labels={labels}
            models={selectableModels}
            providers={providers}
            selected={selectedModels}
            onChange={setSelectedModels}
          />
        ) : null}
      </div>
      <Button type="submit" size="sm" disabled={catalog.pending}>
        {catalog.pending ? labels.memberSavingLabel : labels.memberSaveLabel}
      </Button>
    </form>
  );
}

function MemberPolicySection({
  labels,
  members,
  membersError,
  membersTruncated,
  canManagePolicy,
  providers,
  credentials,
  models,
}: {
  labels: Labels;
  members: LlmConsoleLoaded["members"];
  membersError: string | null;
  membersTruncated: boolean;
  canManagePolicy: boolean;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
}) {
  const { execute } = useActions();
  const memberPolicy = useStateValue(STATE.memberPolicy) as LlmMemberPolicyView | null | undefined;
  const memberLoading = (useStateValue(STATE.memberPolicyLoading) as boolean | undefined) ?? false;
  const memberError = useStateValue(STATE.memberPolicyError) as string | null | undefined;
  const [userId, setUserId] = useState(memberPolicy?.userId ?? "");
  const load = (next: string) => {
    setUserId(next);
    void execute({
      action: "loadLlmMemberPolicy",
      params: next ? { userId: next } : {},
    });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.memberPolicyTitle}</CardTitle>
        <CardDescription>{labels.memberPolicyDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {memberError ? (
          <Alert variant="destructive">
            <AlertDescription>{memberError}</AlertDescription>
          </Alert>
        ) : null}
        {membersError ? (
          <Alert>
            <AlertDescription>
              {fillTemplate(labels.memberRosterErrorTemplate, { error: membersError })}
            </AlertDescription>
          </Alert>
        ) : null}
        {membersTruncated ? (
          <p className="text-xs text-muted-foreground">{labels.memberRosterTruncatedLabel}</p>
        ) : null}
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-64 space-y-1">
            <Label htmlFor="llm-member-user">{labels.memberUserLabel}</Label>
            <select
              id="llm-member-user"
              className={SELECT_CLASS}
              value={members.some((member) => member.userId === userId) ? userId : ""}
              onChange={(event) => load(event.target.value)}
            >
              <option value="">{labels.memberUserPlaceholder}</option>
              {members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {fillTemplate(labels.memberOptionTemplate, {
                    name: member.displayName || member.email,
                    email: member.email,
                  })}
                </option>
              ))}
              {userId && !members.some((member) => member.userId === userId) ? (
                <option value={userId}>{userId}</option>
              ) : null}
            </select>
          </div>
          <div className="min-w-64 space-y-1">
            <Label htmlFor="llm-member-user-id">{labels.memberUserIdLabel}</Label>
            <Input
              id="llm-member-user-id"
              value={userId}
              placeholder={labels.memberUserIdPlaceholder}
              onChange={(event) => setUserId(event.target.value)}
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!userId || memberLoading}
            onClick={() => load(userId)}
          >
            {memberLoading ? labels.memberLoadingLabel : labels.memberLoadLabel}
          </Button>
        </div>
        {memberPolicy && memberPolicy.userId === userId ? (
          <>
            {!canManagePolicy ? (
              <p className="text-sm text-muted-foreground">{labels.memberPolicyReadOnlyLabel}</p>
            ) : null}
            <fieldset disabled={!canManagePolicy} className="contents min-w-0 border-0 p-0">
              <MemberPolicyForm
                key={`${memberPolicy.userId}:${memberPolicy.loadedAt}`}
                labels={labels}
                userId={memberPolicy.userId}
                memberPolicy={memberPolicy}
                providers={providers}
                credentials={credentials}
                models={models}
              />
            </fieldset>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Effective policy
// ---------------------------------------------------------------------------

function EffectiveSection({
  labels,
  effective,
  providers,
}: {
  labels: Labels;
  effective: LlmConsoleLoaded["effective"];
  providers: LlmProviderDto[];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.effectiveTitle}</CardTitle>
        <CardDescription>{labels.effectiveDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-2 text-sm sm:grid-cols-2">
          <p>
            {labels.effectiveFlagsLabel}: {labels.effectiveAllowFallbackLabel} —{" "}
            {effective.allowPlatformFallback ? labels.yesLabel : labels.noLabel}
          </p>
          <p>
            {labels.effectiveFundingOverrideLabel}:{" "}
            {effective.fundingOverride
              ? fundingText(labels, effective.fundingOverride)
              : labels.noneLabel}
          </p>
          <p>
            {labels.effectivePlatformForcedLabel}:{" "}
            {effective.platformForced ? labels.yesLabel : labels.noLabel}
          </p>
          <p>
            {labels.effectiveOverrideLabel}: {overrideStateText(labels, effective.override.state)}
            {effective.override.reason ? ` — ${effective.override.reason}` : ""}
          </p>
          {effective.override.expiresAt ? (
            <p>
              {labels.effectiveOverrideExpiresAtLabel}: {effective.override.expiresAt}
            </p>
          ) : null}
          {effective.override.trialEnd ? (
            <p>
              {labels.effectiveOverrideTrialEndLabel}: {effective.override.trialEnd}
            </p>
          ) : null}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <EffectivePathView
            labels={labels}
            title={labels.effectivePlatformPathLabel}
            path={effective.platform}
            providers={providers}
          />
          <EffectivePathView
            labels={labels}
            title={labels.effectiveByokPathLabel}
            path={effective.byok}
            providers={providers}
          />
        </div>
      </CardContent>
    </Card>
  );
}

function UsageSection({
  labels,
  usage,
  credentials,
  providers,
}: {
  labels: Labels;
  usage: LlmUsageView | null | undefined;
  credentials: LlmCredentialDto[];
  providers: LlmProviderDto[];
}) {
  const { execute } = useActions();
  const usageLoading = (useStateValue(STATE.usageLoading) as boolean | undefined) ?? false;
  const usageError = useStateValue(STATE.usageError) as string | null | undefined;
  // Derived from the loaded view (no local copy): Refresh / filter changes reload `usage`, so the
  // selects always describe the page currently shown.
  const scope = usage?.scope ?? "org";
  const credentialId = usage?.credentialId ?? "";

  const reload = (nextScope: "org" | "own", nextCredentialId: string) => {
    void execute({
      action: "loadLlmUsage",
      params: {
        scope: nextScope,
        ...(nextCredentialId ? { credentialId: nextCredentialId } : {}),
      },
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.usageTitle}</CardTitle>
        <CardDescription>{labels.usageDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {usageError ? (
          <Alert variant="destructive">
            <AlertDescription>{usageError}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="llm-usage-scope">{labels.usageScopeLabel}</Label>
            <select
              id="llm-usage-scope"
              className={SELECT_CLASS}
              value={scope}
              onChange={(event) =>
                reload(event.target.value === "own" ? "own" : "org", credentialId)
              }
            >
              {LLM_USAGE_SCOPES.map((value) => (
                <option key={value} value={value}>
                  {usageScopeText(labels, value)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="llm-usage-credential">{labels.usageCredentialFilterLabel}</Label>
            <select
              id="llm-usage-credential"
              className={SELECT_CLASS}
              value={credentialId}
              onChange={(event) => reload(scope, event.target.value)}
            >
              <option value="">{labels.usageCredentialAllLabel}</option>
              {credentials.map((credential) => (
                <option key={credential.id} value={credential.id}>
                  {credentialOptionLabel(labels, credential, providers)}
                </option>
              ))}
            </select>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={usageLoading}
            onClick={() => reload(scope, credentialId)}
          >
            {usageLoading ? labels.refreshingLabel : labels.refreshLabel}
          </Button>
        </div>
        {usage ? (
          <>
            <div className="space-y-2 rounded-md border p-3 text-sm">
              <p>
                {fillTemplate(labels.usagePeriodTemplate, { period: usage.period })}
                {" · "}
                {fillTemplate(labels.usagePageTemplate, {
                  page: formatCount(usage.index + 1),
                })}
              </p>
              <p className="font-medium">
                {labels.usageSummaryTotalLabel}:{" "}
                {fillTemplate(labels.usageTotalTemplate, {
                  total: formatCount(usage.summary.total.tokensTotal),
                  runs: formatCount(usage.summary.total.runs),
                  in: formatCount(usage.summary.total.tokensIn),
                  out: formatCount(usage.summary.total.tokensOut),
                })}
              </p>
              {usage.summary.total.runs > 0 ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-medium">{labels.usageByCredentialLabel}</p>
                    <BucketList
                      labels={labels}
                      buckets={usage.summary.byCredential}
                      credentials={credentials}
                    />
                  </div>
                  {usage.summary.byUser.some((bucket) => bucket.key !== null) ? (
                    <div>
                      <p className="text-xs font-medium">{labels.usageByUserLabel}</p>
                      <BucketList
                        labels={labels}
                        buckets={usage.summary.byUser.filter((bucket) => bucket.key !== null)}
                        credentials={credentials}
                      />
                    </div>
                  ) : usage.summary.byUser.some(
                      (bucket) => bucket.key === null && bucket.tokensTotal > 0,
                    ) ? (
                    <div>
                      <p className="text-xs font-medium">{labels.usageByUserLabel}</p>
                      <p className="text-xs text-muted-foreground">
                        {labels.usageByUserSystemOnlyLabel}
                      </p>
                    </div>
                  ) : null}
                  <div>
                    <p className="text-xs font-medium">{labels.usageByModelLabel}</p>
                    <BucketList
                      labels={labels}
                      buckets={usage.summary.byModel}
                      credentials={credentials}
                    />
                  </div>
                  <div>
                    <p className="text-xs font-medium">{labels.usageByFundingLabel}</p>
                    <BucketList
                      labels={labels}
                      buckets={usage.summary.byFunding}
                      credentials={credentials}
                    />
                  </div>
                </div>
              ) : null}
            </div>
            {usage.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.usageEmptyLabel}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-1 pr-2">{labels.usageWhenColumnLabel}</th>
                      <th className="py-1 pr-2">{labels.usageUserColumnLabel}</th>
                      <th className="py-1 pr-2">{labels.usageModelColumnLabel}</th>
                      <th className="py-1 pr-2">{labels.usageProviderColumnLabel}</th>
                      <th className="py-1 pr-2">{labels.usageCredentialColumnLabel}</th>
                      <th className="py-1 pr-2">{labels.usageFundingColumnLabel}</th>
                      <th className="py-1">{labels.usageTokensColumnLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.items.map((row) => (
                      <tr key={row.id} className="border-b">
                        <td className="py-1 pr-2 text-xs">{row.createdAt}</td>
                        <td className="py-1 pr-2 text-xs">
                          {row.userId ?? labels.usageUnattributedLabel}
                        </td>
                        <td className="py-1 pr-2 font-mono text-xs">{row.model}</td>
                        <td className="py-1 pr-2 text-xs">
                          {row.providerId ? providerNameFor(row.providerId, providers) : ""}
                        </td>
                        <td className="py-1 pr-2 text-xs">
                          {row.funding === "platform"
                            ? labels.usagePlatformBucketLabel
                            : (usageBucketLabel(labels, row.credentialId, credentials) ??
                              labels.usageUnattributedLabel)}
                        </td>
                        <td className="py-1 pr-2 text-xs">{fundingText(labels, row.funding)}</td>
                        <td className="py-1 text-xs">{formatCount(row.tokensTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={usage.index <= 0 || usageLoading}
                onClick={() => void execute({ action: "previousLlmUsagePage" })}
              >
                {labels.usagePreviousPageLabel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!usage.nextCursor || usageLoading}
                onClick={() => void execute({ action: "nextLlmUsagePage" })}
              >
                {labels.usageNextPageLabel}
              </Button>
            </div>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Body + page wrapper
// ---------------------------------------------------------------------------

function LlmSettingsAdminBody({ props: labels }: ComponentCtx<LlmSettingsAdminLabels>) {
  const { execute } = useActions();
  const { session } = useAdminSession();
  // L2 split: policy/member-policy writes need an agent-policy permission; the route itself is
  // `integrations:manage` (the only tenant role holding it is admin, which also holds both). Kept
  // explicit so a future wider route cannot show a policy Save that would 403.
  const canManagePolicy = session
    ? sessionHasPermission(session, PERMISSIONS.AGENT_MANAGE) ||
      sessionHasPermission(session, PERMISSIONS.AUTH_MANAGE)
    : true;

  const loaded = useStateValue(STATE.loaded) as LlmConsoleLoaded | null | undefined;
  const loading = (useStateValue(STATE.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(STATE.error) as string | null | undefined;
  const notice = useStateValue(STATE.notice) as LlmNotice | null | undefined;
  const usage = useStateValue(STATE.usage) as LlmUsageView | null | undefined;
  const keySummary = useStateValue(STATE.keySummary) as LlmKeySummaryView | null | undefined;
  const keySummaryError = useStateValue(STATE.keySummaryError) as string | null | undefined;
  const loadingRefreshing = useStateValue(STATE.loading) as boolean | undefined;
  const surface = labels.surface;
  const [tab, setTab] = useState<"providers" | "credentials" | "models">("providers");
  const tabs = [
    { id: "providers", label: labels.providersTitle },
    { id: "credentials", label: labels.credentialsTitle },
    { id: "models", label: labels.modelsTitle },
  ] as const;
  const refresh = () => {
    // Re-issue the current usage filter so Refresh does not silently reset the page to org/all.
    void execute({
      action: "loadLlmSettings",
      params: usage
        ? {
            usageScope: usage.scope,
            ...(usage.credentialId ? { usageCredentialId: usage.credentialId } : {}),
          }
        : {},
    });
  };

  return (
    <Card>
      <CardContent className="space-y-6 p-6">
        {loading || !loaded ? (
          <p className="text-sm text-muted-foreground">
            {loading ? labels.loadingLabel : labels.errorLabel}
          </p>
        ) : null}
        {loadError ? (
          <Alert variant="destructive">
            <AlertDescription>
              {labels.errorLabel} {loadError}
            </AlertDescription>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void execute({ action: "loadLlmSettings" })}
            >
              {labels.retryLabel}
            </Button>
          </Alert>
        ) : null}
        {notice ? (
          <Alert>
            <AlertDescription>{noticeText(labels, notice)}</AlertDescription>
          </Alert>
        ) : null}
        {loaded ? (
          <>
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={Boolean(loadingRefreshing)}
                onClick={refresh}
              >
                {loadingRefreshing ? labels.refreshingLabel : labels.refreshLabel}
              </Button>
            </div>
            {surface === "models" ? (
              <>
                <TabList
                  idPrefix="llm"
                  ariaLabel={labels.tabsAriaLabel}
                  tabs={tabs.map(({ id, label }) => ({ id, label }))}
                  active={tab}
                  onChange={(id) => {
                    const next = tabs.find((entry) => entry.id === id);
                    if (next) setTab(next.id);
                  }}
                />
                <div
                  role="tabpanel"
                  id="llm-panel-providers"
                  aria-labelledby="llm-tab-providers"
                  hidden={tab !== "providers"}
                >
                  <ProvidersSection
                    labels={labels}
                    providers={loaded.providers}
                    credentials={loaded.credentials}
                    effective={loaded.effective}
                    loadedAt={loaded.loadedAt}
                  />
                </div>
                <div
                  role="tabpanel"
                  id="llm-panel-credentials"
                  aria-labelledby="llm-tab-credentials"
                  hidden={tab !== "credentials"}
                >
                  <CredentialsSection
                    labels={labels}
                    providers={loaded.providers}
                    credentials={loaded.credentials}
                    models={loaded.models}
                    policy={loaded.policy}
                    keySummary={keySummary}
                    keySummaryError={keySummaryError}
                    loadedAt={loaded.loadedAt}
                  />
                </div>
                <div
                  role="tabpanel"
                  id="llm-panel-models"
                  aria-labelledby="llm-tab-models"
                  hidden={tab !== "models"}
                >
                  <ModelsSection
                    labels={labels}
                    providers={loaded.providers}
                    models={loaded.models}
                    loadedAt={loaded.loadedAt}
                  />
                </div>
              </>
            ) : null}
            {surface === "tokens" ? (
              <div className="space-y-6">
                <PolicySection
                  labels={labels}
                  policy={loaded.policy}
                  providers={loaded.providers}
                  credentials={loaded.credentials}
                  models={loaded.models}
                  canManagePolicy={canManagePolicy}
                  loadedAt={loaded.loadedAt}
                />
                <MemberPolicySection
                  labels={labels}
                  members={loaded.members}
                  membersError={loaded.membersError}
                  membersTruncated={loaded.membersTruncated}
                  canManagePolicy={canManagePolicy}
                  providers={loaded.providers}
                  credentials={loaded.credentials}
                  models={loaded.models}
                />
                <EffectiveSection
                  labels={labels}
                  effective={loaded.effective}
                  providers={loaded.providers}
                />
              </div>
            ) : null}
            {surface === "usage" ? (
              <UsageSection
                labels={labels}
                usage={usage}
                credentials={loaded.credentials}
                providers={loaded.providers}
              />
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function LlmSettingsAdmin(props: ComponentCtx<LlmSettingsAdminLabels>) {
  const routeId =
    props.props.surface === "tokens"
      ? "ai.limits"
      : props.props.surface === "usage"
        ? "ai.usage"
        : "ai";
  const write = useAdminRouteState(routeId);
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <LlmSettingsAdminBody {...props} />
    </AdminWriteScope>
  );
}
