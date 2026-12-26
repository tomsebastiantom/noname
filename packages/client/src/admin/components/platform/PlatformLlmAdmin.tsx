import { useActions, useStateValue } from "@json-render/react";
import type {
  LlmCredentialDto,
  LlmModelDto,
  LlmPlatformOrgPolicyDto,
  LlmPlatformPolicyDto,
  LlmProviderDto,
} from "@noname/contracts";
import { LLM_FUNDING_SOURCES, LLM_PROVIDER_KINDS, LLM_PROVIDER_STATUSES } from "@noname/contracts";
import { useEffect, useState } from "react";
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
  PlatformLlmLoaded,
  PlatformLlmNotice,
  PlatformLlmOrgView,
  PlatformLlmTestResultView,
  PlatformOrgUsageView,
} from "../../../core/actions/platform-llm";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import {
  availableModelChoices,
  credentialStatusText,
  EMPTY_LIMIT_INPUTS,
  fillTemplate,
  formatCount,
  fromDateTimeLocal,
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
  providerNameFor,
  providerStatusText,
  toDateTimeLocal,
} from "../integrations/llm-admin-model";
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
} from "../integrations/llm-admin-widgets";

/**
 * Platform `Platform LLM` console (`/admin/platform/llm`, LLM RFC §10).
 *
 * Platform-only (`platform:llm_manage`). Sections: platform providers (retire = status disabled),
 * platform credentials (governance/status/rotate/revoke/test/refresh/default), platform policy,
 * per-org overrides (selectable orgs only; GET/PUT/DELETE; 404 surfaced), effective preview and
 * full-fidelity per-org usage (org id required; raw credential ids allowed). The selected org is
 * preserved across Refresh and every mutation that can change a tenant's effective view reloads the
 * selected organization's override/effective/usage.
 */

/** Flat label props, derived from the catalog schema (one source of truth for the prop names/types). */
export type PlatformLlmAdminLabels =
  import("@noname/catalog").AdminComponentProps<"PlatformLlmAdmin">;

const STATE = ADMIN_STATE.platformLlm;

type Labels = PlatformLlmAdminLabels;

function noticeText(labels: Labels, notice: PlatformLlmNotice | null | undefined): string | null {
  if (!notice) return null;
  switch (notice.kind) {
    case "providerCreated":
      return labels.noticeProviderCreated;
    case "providerUpdated":
      return labels.noticeProviderUpdated;
    case "providerStatusUpdated":
      return labels.noticeProviderStatusUpdated;
    case "credentialCreated":
      return labels.noticeCredentialCreated;
    case "credentialUpdated":
      return labels.noticeCredentialUpdated;
    case "credentialGovernanceUpdated":
      return labels.noticeCredentialGovernanceUpdated;
    case "credentialStatusUpdated":
      return labels.noticeCredentialStatusUpdated;
    case "credentialRotated":
      return labels.noticeCredentialRotated;
    case "credentialRevoked":
      return labels.noticeCredentialRevoked;
    case "modelsRefreshed":
      return fillTemplate(labels.noticeModelsRefreshedTemplate, {
        fetched: formatCount(notice.fetched),
        markedUnavailable: formatCount(notice.markedUnavailable),
      });
    case "modelsRefreshQueued":
      return labels.noticeModelsRefreshQueued;
    case "modelsRefreshReconciled":
      return labels.noticeModelsRefreshReconciled;
    case "defaultCredentialSet":
      return labels.noticeDefaultCredentialSet;
    case "modelAdded":
      return labels.noticeModelAdded;
    case "modelAvailabilityUpdated":
      return labels.noticeModelAvailabilityUpdated;
    case "policySaved":
      return labels.noticePolicySaved;
    case "orgPolicySaved":
      return labels.noticeOrgPolicySaved;
    case "orgPolicyDeleted":
      return labels.noticeOrgPolicyDeleted;
  }
}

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
        action: "updatePlatformLlmProvider",
        params: { providerId: provider.id, patch, ...(clear.length ? { clear } : {}) },
        onSuccess: onDone,
      });
      return;
    }
    void catalog.submit({
      action: "createPlatformLlmProvider",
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
          <Label htmlFor="platform-provider-name">{labels.providerNameLabel}</Label>
          <Input
            id="platform-provider-name"
            value={name}
            placeholder={labels.providerNamePlaceholder}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="platform-provider-kind">{labels.providerKindLabel}</Label>
          <select
            id="platform-provider-kind"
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
          <Label htmlFor="platform-provider-baseurl">{labels.providerBaseUrlLabel}</Label>
          <Input
            id="platform-provider-baseurl"
            value={baseUrl}
            placeholder={labels.providerBaseUrlPlaceholder}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">{labels.providerBaseUrlHelper}</p>
        </div>
        {editing ? (
          <div className="space-y-1">
            <Label htmlFor="platform-provider-status">{labels.providerStatusLabel}</Label>
            <select
              id="platform-provider-status"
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
  loadedAt,
}: {
  labels: Labels;
  providers: LlmProviderDto[];
  loadedAt: number;
}) {
  const catalog = useCatalogSubmit();
  const [editingId, setEditingId] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.providersTitle}</CardTitle>
        <CardDescription>{labels.providersDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {catalog.error ? (
          <Alert variant="destructive">
            <AlertDescription>{catalog.error}</AlertDescription>
          </Alert>
        ) : null}
        {providers.length === 0 ? (
          <p className="text-sm text-muted-foreground">{labels.providersEmptyLabel}</p>
        ) : (
          <ul className="space-y-2">
            {providers.map((provider) => (
              <li key={provider.id} className="rounded-md border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{provider.name}</span>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                        {providerKindText(labels, provider.kind)}
                      </span>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                        {providerStatusText(labels, provider.status)}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {provider.baseUrl ?? labels.providerDefaultEndpointLabel}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setEditingId(provider.id)}
                    >
                      {labels.providerEditLabel}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={provider.status === "active" ? "destructive" : "outline"}
                      disabled={catalog.pending}
                      onClick={() =>
                        void catalog.submit({
                          action: "setPlatformLlmProviderStatus",
                          params: {
                            providerId: provider.id,
                            status: provider.status === "active" ? "disabled" : "active",
                          },
                        })
                      }
                    >
                      {provider.status === "active"
                        ? labels.providerRetireLabel
                        : labels.providerActivateLabel}
                    </Button>
                  </div>
                </div>
                {editingId === provider.id ? (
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
            ))}
          </ul>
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
// Platform credentials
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
  const [providerId, setProviderId] = useState("");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [trial, setTrial] = useState(false);
  const [expiresAt, setExpiresAt] = useState("");
  const [defaultModelKey, setDefaultModelKey] = useState("");
  const [restrict, setRestrict] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [limits, setLimits] = useState<LimitInputs>(EMPTY_LIMIT_INPUTS);
  const [formError, setFormError] = useState<string | null>(null);
  const selectableModels = availableModelChoices(models);
  const submit = () => {
    setFormError(null);
    if (!isValidApiKey(apiKey)) {
      setFormError(labels.credentialApiKeyInvalidLabel);
      return;
    }
    const parsedLimits = limitsFromInputs(limits);
    if (!parsedLimits.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const expiry = fromDateTimeLocal(expiresAt);
    if (expiry === undefined) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const defaultModel = defaultModelKey ? parseModelKey(defaultModelKey) : null;
    void catalog.submit({
      action: "createPlatformLlmCredential",
      params: {
        providerId,
        label: label.trim(),
        apiKey: apiKey.trim(),
        funding: "platform",
        trial,
        ...(expiry ? { expiresAt: expiry } : {}),
        ...(defaultModel ? { defaultModel } : {}),
        ...(restrict ? { modelAllowlist: selected.map(parseModelKey).filter(Boolean) } : {}),
        ...(hasAnyCap(limits) ? { limits: parsedLimits.value } : {}),
      },
      onSuccess: () => {
        setApiKey("");
        setLabel("");
        setTrial(false);
        setExpiresAt("");
        setDefaultModelKey("");
        setRestrict(false);
        setSelected([]);
        setLimits(EMPTY_LIMIT_INPUTS);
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
          <Label htmlFor="platform-credential-create-provider">
            {labels.credentialProviderLabel}
          </Label>
          <select
            id="platform-credential-create-provider"
            className={SELECT_CLASS}
            value={providerId}
            onChange={(event) => setProviderId(event.target.value)}
          >
            <option value="">{labels.credentialProviderPlaceholder}</option>
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="platform-credential-create-label">{labels.credentialLabelLabel}</Label>
          <Input
            id="platform-credential-create-label"
            value={label}
            placeholder={labels.credentialLabelPlaceholder}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="platform-credential-create-api-key">{labels.credentialApiKeyLabel}</Label>
          <Input
            id="platform-credential-create-api-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            placeholder={labels.credentialApiKeyPlaceholder}
            onChange={(event) => setApiKey(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">{labels.credentialApiKeyHelper}</p>
        </div>
        <div className="space-y-1">
          <Label>{labels.credentialDefaultModelLabel}</Label>
          <ModelRefSelect
            id="platform-credential-create-default-model"
            labels={labels}
            models={selectableModels}
            providers={providers}
            value={defaultModelKey}
            onChange={setDefaultModelKey}
            noneLabel={labels.credentialDefaultModelNoneLabel}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.credentialExpiresAtLabel}</Label>
          <Input
            type="datetime-local"
            value={expiresAt}
            onChange={(event) => setExpiresAt(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={trial}
              onChange={(event) => setTrial(event.target.checked)}
            />
            <span>{labels.credentialTrialLabel}</span>
          </label>
        </div>
        <div className="space-y-1">
          <Label>{labels.credentialLimitsLabel}</Label>
          <LimitsFields
            idPrefix="platform-credential-create"
            labels={labels}
            inputs={limits}
            onChange={setLimits}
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
  providers,
  models,
  loadedAt,
}: {
  labels: Labels;
  credential: LlmCredentialDto;
  policy: LlmPlatformPolicyDto;
  providers: LlmProviderDto[];
  models: LlmModelDto[];
  loadedAt: number;
}) {
  const catalog = useCatalogSubmit();
  const actions = useActions();
  const [mode, setMode] = useState<"none" | "edit" | "governance" | "rotate">("none");
  const [label, setLabel] = useState(credential.label);
  const [defaultModelKey, setDefaultModelKey] = useState(
    credential.defaultModel ? modelKey(credential.defaultModel) : "",
  );
  const [restrict, setRestrict] = useState(credential.modelAllowlist !== null);
  const [selected, setSelected] = useState<string[]>(modelRefsKey(credential.modelAllowlist ?? []));
  const [limits, setLimits] = useState<LimitInputs>(limitInputsFrom(credential.limits));
  const [trial, setTrial] = useState(credential.trial);
  const [expiresAt, setExpiresAt] = useState(toDateTimeLocal(credential.expiresAt));
  const [disabledReason, setDisabledReason] = useState(credential.governance.disabledReason ?? "");
  const [apiKey, setApiKey] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const testResult = useStateValue(STATE.testResult) as
    | PlatformLlmTestResultView
    | null
    | undefined;
  const isDefault = policy.defaultCredentialId === credential.id;
  const revoked = credential.status === "revoked";
  const selectableModels = availableModelChoices(models);

  const saveEdit = () => {
    setFormError(null);
    const parsedLimits = limitsFromInputs(limits);
    if (!parsedLimits.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const defaultModel = defaultModelKey ? parseModelKey(defaultModelKey) : null;
    const clear: string[] = [];
    if (!defaultModel) clear.push("defaultModel");
    if (!restrict) clear.push("modelAllowlist");
    void catalog.submit({
      action: "updatePlatformLlmCredential",
      params: {
        credentialId: credential.id,
        patch: {
          label: label.trim(),
          limits: parsedLimits.value,
          ...(defaultModel ? { defaultModel } : {}),
          ...(restrict ? { modelAllowlist: selected.map(parseModelKey).filter(Boolean) } : {}),
        },
        ...(clear.length ? { clear } : {}),
      },
      onSuccess: () => setMode("none"),
    });
  };

  const saveGovernance = () => {
    setFormError(null);
    const expiry = fromDateTimeLocal(expiresAt);
    if (expiry === undefined) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const clear: string[] = [];
    if (!expiry) clear.push("expiresAt");
    if (!disabledReason.trim()) clear.push("disabledReason");
    void catalog.submit({
      action: "governPlatformLlmCredential",
      params: {
        credentialId: credential.id,
        patch: {
          funding: "platform",
          trial,
          ...(expiry ? { expiresAt: expiry } : {}),
          ...(disabledReason.trim() ? { disabledReason: disabledReason.trim() } : {}),
        },
        ...(clear.length ? { clear } : {}),
      },
      onSuccess: () => setMode("none"),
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
            {credential.trial ? (
              <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                {labels.trialBadgeLabel}
              </span>
            ) : null}
            {isDefault ? (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs">
                {labels.credentialDefaultBadgeLabel}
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
          {credential.expiresAt ? (
            <p className="text-xs text-muted-foreground">
              {labels.expiresAtLabel}: {credential.expiresAt}
            </p>
          ) : null}
          {credential.governance.disabledReason ? (
            <p className="text-xs text-muted-foreground">
              {labels.disabledReasonLabel}: {credential.governance.disabledReason}
            </p>
          ) : null}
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
                      action: "testPlatformLlmCredential",
                      params: { credentialId: credential.id },
                    });
                  })
                }
              >
                {labels.credentialTestLabel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={catalog.pending}
                onClick={() =>
                  void catalog.submit({
                    action: "refreshPlatformLlmCredentialModels",
                    params: { credentialId: credential.id },
                  })
                }
              >
                {labels.credentialRefreshModelsLabel}
              </Button>
            </>
          ) : null}
          {credential.status === "active" || credential.status === "disabled" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={catalog.pending}
              onClick={() =>
                void catalog.submit({
                  action: "setPlatformLlmCredentialStatus",
                  params: {
                    credentialId: credential.id,
                    status: credential.status === "active" ? "disabled" : "active",
                  },
                })
              }
            >
              {credential.status === "active"
                ? labels.credentialDisableLabel
                : labels.credentialEnableLabel}
            </Button>
          ) : null}
          {!revoked ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={catalog.pending || isDefault}
                onClick={() =>
                  void catalog.submit({
                    action: "setPlatformLlmDefaultCredential",
                    params: { credentialId: credential.id },
                  })
                }
              >
                {labels.credentialSetDefaultLabel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={mode === "edit" ? "secondary" : "ghost"}
                onClick={() => setMode(mode === "edit" ? "none" : "edit")}
              >
                {mode === "edit" ? labels.credentialCancelLabel : labels.credentialEditLabel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={mode === "governance" ? "secondary" : "ghost"}
                onClick={() => setMode(mode === "governance" ? "none" : "governance")}
              >
                {labels.credentialGovernanceLabel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={mode === "rotate" ? "secondary" : "ghost"}
                onClick={() => {
                  setMode(mode === "rotate" ? "none" : "rotate");
                  setApiKey("");
                }}
              >
                {labels.credentialRotateLabel}
              </Button>
            </>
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
                    action: "revokePlatformLlmCredential",
                    params: { credentialId: credential.id },
                  });
                }
              }}
            >
              {labels.credentialRevokeLabel}
            </Button>
          ) : null}
        </div>
      </div>
      <TestResultLine labels={labels} credentialId={credential.id} result={testResult} />
      {mode === "edit" && !revoked ? (
        <div key={`edit:${credential.id}:${loadedAt}`} className="space-y-3 rounded-md border p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>{labels.credentialLabelLabel}</Label>
              <Input value={label} onChange={(event) => setLabel(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>{labels.credentialDefaultModelLabel}</Label>
              <ModelRefSelect
                id={`platform-credential-default-model-${credential.id}`}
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
              idPrefix={`platform-credential-${credential.id}`}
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
            onClick={saveEdit}
          >
            {catalog.pending ? labels.credentialSavingLabel : labels.credentialSaveLabel}
          </Button>
        </div>
      ) : null}
      {mode === "governance" && !revoked ? (
        <div
          key={`governance:${credential.id}:${loadedAt}`}
          className="space-y-3 rounded-md border p-3"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>{labels.credentialExpiresAtLabel}</Label>
              <Input
                type="datetime-local"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label className="mt-6 flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={trial}
                  onChange={(event) => setTrial(event.target.checked)}
                />
                <span>{labels.credentialTrialLabel}</span>
              </label>
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label>{labels.credentialDisabledReasonLabel}</Label>
              <Input
                value={disabledReason}
                placeholder={labels.credentialDisabledReasonPlaceholder}
                onChange={(event) => setDisabledReason(event.target.value)}
              />
            </div>
          </div>
          <Button type="button" size="sm" disabled={catalog.pending} onClick={saveGovernance}>
            {catalog.pending ? labels.credentialSavingLabel : labels.credentialGovernanceSaveLabel}
          </Button>
        </div>
      ) : null}
      {mode === "rotate" && !revoked ? (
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
                action: "rotatePlatformLlmCredential",
                params: { credentialId: credential.id, apiKey: apiKey.trim() },
                onSuccess: () => {
                  setApiKey("");
                  setMode("none");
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

function TestResultLine({
  labels,
  credentialId,
  result,
}: {
  labels: Labels;
  credentialId: string;
  result: PlatformLlmTestResultView | null | undefined;
}) {
  if (!result || result.credentialId !== credentialId) return null;
  return (
    <Alert variant={result.ok ? "default" : "destructive"}>
      <AlertDescription>
        {result.ok
          ? result.credentialVerified
            ? fillTemplate(labels.credentialTestOkTemplate, {
                count: formatCount(result.modelCount),
                latency: formatCount(result.latencyMs ?? 0),
              })
            : fillTemplate(labels.credentialModelsListedUnverifiedTemplate, {
                count: formatCount(result.modelCount),
                latency: formatCount(result.latencyMs ?? 0),
              })
          : fillTemplate(labels.credentialTestFailedTemplate, {
              error: result.error ?? "",
            })}
      </AlertDescription>
    </Alert>
  );
}

function CredentialsSection({
  labels,
  providers,
  credentials,
  models,
  policy,
  loadedAt,
}: {
  labels: Labels;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
  policy: LlmPlatformPolicyDto;
  loadedAt: number;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.credentialsTitle}</CardTitle>
        <CardDescription>{labels.credentialsDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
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
                providers={providers}
                models={models}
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
  // D-042: the same shared catalogue view as the tenant console (search on model id/display
  // name/provider, provider filter reset when its option vanishes, 25 rows/page).
  const view = modelCatalogueView(models, providers, {
    search,
    providerFilter,
    page,
  });
  useEffect(() => {
    if (view.providerFilter !== providerFilter) setProviderFilter(view.providerFilter);
  }, [view.providerFilter, providerFilter]);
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
                <option value="">
                  {labels.modelFilterAllProvidersLabel ?? labels.modelProviderLabel}
                </option>
                {view.providersWithModels.map((provider) => (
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
                    {view.visible.map((model) => (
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
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={catalog.pending}
                            onClick={() =>
                              void catalog.submit({
                                action: "setPlatformLlmModelAvailability",
                                params: {
                                  providerId: model.providerId,
                                  modelId: model.modelId,
                                  available: !model.available,
                                },
                              })
                            }
                          >
                            {model.available ? labels.modelDisableLabel : labels.modelEnableLabel}
                          </Button>
                        </td>
                      </tr>
                    ))}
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
        {providers.length > 0 ? (
          <form
            key={`model-add:${loadedAt}`}
            className="space-y-3 rounded-md border p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!providerId || !modelId.trim()) return;
              void catalog.submit({
                action: "addPlatformLlmModel",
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
                  {providers.map((provider) => (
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
// Platform policy
// ---------------------------------------------------------------------------

function PlatformPolicyForm({
  labels,
  policy,
  providers,
  credentials,
  models,
}: {
  labels: Labels;
  policy: LlmPlatformPolicyDto;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
}) {
  const catalog = useCatalogSubmit();
  const [defaultModelKey, setDefaultModelKey] = useState(
    policy.defaultModel ? modelKey(policy.defaultModel) : "",
  );
  const [defaultCredentialId, setDefaultCredentialId] = useState(policy.defaultCredentialId ?? "");
  const [restrictModels, setRestrictModels] = useState(policy.allowedModels !== null);
  const [selectedModels, setSelectedModels] = useState<string[]>(
    modelRefsKey(policy.allowedModels ?? []),
  );
  const [restrictProviders, setRestrictProviders] = useState(policy.allowedProviders !== null);
  const [selectedProviders, setSelectedProviders] = useState<string[]>(
    policy.allowedProviders ?? [],
  );
  const [limitDefaults, setLimitDefaults] = useState<LimitInputs>(
    limitInputsFrom(policy.limitDefaults),
  );
  const [hardCaps, setHardCaps] = useState<LimitInputs>(limitInputsFrom(policy.hardCaps));
  const [userDefaults, setUserDefaults] = useState<LimitInputs>(
    limitInputsFrom(policy.userDefaults),
  );
  const [alertPercent, setAlertPercent] = useState(
    policy.alertThresholds?.monthlyTokensPercent == null
      ? ""
      : String(policy.alertThresholds.monthlyTokensPercent),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const selectableModels = availableModelChoices(models);
  const toggleProvider = (id: string, checked: boolean) =>
    setSelectedProviders((current) =>
      checked ? [...new Set([...current, id])] : current.filter((entry) => entry !== id),
    );

  const save = () => {
    setFormError(null);
    const parsedDefaults = limitsFromInputs(limitDefaults);
    const parsedHard = limitsFromInputs(hardCaps);
    const parsedUser = limitsFromInputs(userDefaults);
    if (!parsedDefaults.ok || !parsedHard.ok || !parsedUser.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const parsedAlert = parseAlertPercent(alertPercent);
    if (!parsedAlert.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const alert = parsedAlert.value;
    const defaultModel = defaultModelKey ? parseModelKey(defaultModelKey) : null;
    const clear: string[] = [];
    if (!defaultModel) clear.push("defaultModel");
    if (!defaultCredentialId) clear.push("defaultCredentialId");
    if (!restrictModels) clear.push("allowedModels");
    if (!restrictProviders) clear.push("allowedProviders");
    if (alert === null) clear.push("alertThresholds");
    const patch: Record<string, unknown> = {
      limitDefaults: parsedDefaults.value,
      hardCaps: parsedHard.value,
      userDefaults: parsedUser.value,
      ...(defaultModel ? { defaultModel } : {}),
      ...(defaultCredentialId ? { defaultCredentialId } : {}),
      ...(restrictModels
        ? { allowedModels: selectedModels.map(parseModelKey).filter(Boolean) }
        : {}),
      ...(restrictProviders ? { allowedProviders: selectedProviders } : {}),
      ...(alert === null ? {} : { alertThresholds: { monthlyTokensPercent: alert } }),
    };
    void catalog.submit({
      action: "savePlatformLlmPolicy",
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
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label>{labels.policyDefaultModelLabel}</Label>
          <ModelRefSelect
            id="platform-policy-default-model"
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
          <select
            className={SELECT_CLASS}
            value={defaultCredentialId}
            onChange={(event) => setDefaultCredentialId(event.target.value)}
          >
            <option value="">{labels.policyDefaultCredentialNoneLabel}</option>
            {credentials.map((credential) => (
              <option key={credential.id} value={credential.id}>
                {credentialOptionLabel(labels, credential, providers)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={restrictModels}
            onChange={(event) => setRestrictModels(event.target.checked)}
          />
          <span>{labels.policyAllowedModelsRestrictLabel}</span>
        </label>
        {restrictModels ? (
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
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={restrictProviders}
            onChange={(event) => setRestrictProviders(event.target.checked)}
          />
          <span>{labels.policyAllowedProvidersRestrictLabel}</span>
        </label>
        {restrictProviders ? (
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
            {providers.map((provider) => (
              <label key={provider.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={selectedProviders.includes(provider.id)}
                  onChange={(event) => toggleProvider(provider.id, event.target.checked)}
                />
                <span>{provider.name}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <p className="text-sm font-medium">{labels.policyLimitDefaultsLabel}</p>
          <LimitsFields
            idPrefix="platform-policy-limit-defaults"
            labels={labels}
            inputs={limitDefaults}
            onChange={setLimitDefaults}
          />
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">{labels.policyHardCapsLabel}</p>
          <LimitsFields
            idPrefix="platform-policy-hard-caps"
            labels={labels}
            inputs={hardCaps}
            onChange={setHardCaps}
          />
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">{labels.policyUserDefaultsLabel}</p>
          <LimitsFields
            idPrefix="platform-policy-user-defaults"
            labels={labels}
            inputs={userDefaults}
            onChange={setUserDefaults}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.policyAlertThresholdsLabel}</Label>
          <Input
            inputMode="numeric"
            value={alertPercent}
            placeholder={labels.policyAlertThresholdPlaceholder}
            onChange={(event) => setAlertPercent(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">{labels.policyAlertThresholdsHelper}</p>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{labels.policyOverridesHelper}</p>
      <Button type="submit" size="sm" disabled={catalog.pending}>
        {catalog.pending ? labels.policySavingLabel : labels.policySaveLabel}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Per-org override + effective preview
// ---------------------------------------------------------------------------

function OrgOverrideForm({
  labels,
  orgId,
  policy,
  platformPolicy,
  providers,
  credentials,
  models,
  loadedAt,
}: {
  labels: Labels;
  orgId: string;
  policy: LlmPlatformOrgPolicyDto | null;
  /** The platform policy: an org allowlist can only narrow it, and the picker shows its set. */
  platformPolicy: LlmPlatformPolicyDto;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
  loadedAt: number;
}) {
  const catalog = useCatalogSubmit();
  const [enabled, setEnabled] = useState(policy?.enabled ?? true);
  const [fundingOverride, setFundingOverride] = useState(policy?.fundingOverride ?? "");
  const [defaultModelKey, setDefaultModelKey] = useState(
    policy?.defaultModel ? modelKey(policy.defaultModel) : "",
  );
  const [restrictModels, setRestrictModels] = useState(policy?.allowedModels != null);
  const [selectedModels, setSelectedModels] = useState<string[]>(
    modelRefsKey(policy?.allowedModels ?? []),
  );
  const [restrictProviders, setRestrictProviders] = useState(policy?.allowedProviders != null);
  const [selectedProviders, setSelectedProviders] = useState<string[]>(
    policy?.allowedProviders ?? [],
  );
  const [limits, setLimits] = useState<LimitInputs>(limitInputsFrom(policy?.limits));
  const [userLimitsText, setUserLimitsText] = useState(
    JSON.stringify(policy?.userLimits ?? {}, null, 2),
  );
  const [restrictCredentials, setRestrictCredentials] = useState(policy?.credentialIds != null);
  const [selectedCredentials, setSelectedCredentials] = useState<string[]>(
    policy?.credentialIds ?? [],
  );
  const [trialEnd, setTrialEnd] = useState(toDateTimeLocal(policy?.trialEnd));
  const [expiresAt, setExpiresAt] = useState(toDateTimeLocal(policy?.expiresAt));
  const [reason, setReason] = useState(policy?.reason ?? "");
  const [alertPercent, setAlertPercent] = useState(
    policy?.alertThresholds?.monthlyTokensPercent == null
      ? ""
      : String(policy.alertThresholds.monthlyTokensPercent),
  );
  const [formError, setFormError] = useState<string | null>(null);
  // A per-org allowlist narrows the platform list: only platform-allowed models can take effect.
  const platformAllowedModels =
    platformPolicy.allowedModels === null
      ? models
      : models.filter((model) =>
          platformPolicy.allowedModels?.some(
            (ref) => ref.providerId === model.providerId && ref.modelId === model.modelId,
          ),
        );
  const selectableModels = availableModelChoices(platformAllowedModels);

  const toggleProvider = (id: string, checked: boolean) =>
    setSelectedProviders((current) =>
      checked ? [...new Set([...current, id])] : current.filter((entry) => entry !== id),
    );
  const toggleCredential = (id: string, checked: boolean) =>
    setSelectedCredentials((current) =>
      checked ? [...new Set([...current, id])] : current.filter((entry) => entry !== id),
    );

  const save = () => {
    setFormError(null);
    const parsedLimits = limitsFromInputs(limits);
    if (!parsedLimits.ok) {
      setFormError(labels.orgPolicyInvalidLimitLabel);
      return;
    }
    const parsedUserLimits = parseJsonObject(userLimitsText);
    if (!parsedUserLimits.ok) {
      setFormError(labels.orgPolicyInvalidJsonLabel);
      return;
    }
    const parsedAlert = parseAlertPercent(alertPercent);
    if (!parsedAlert.ok) {
      setFormError(labels.orgPolicyInvalidLimitLabel);
      return;
    }
    const alert = parsedAlert.value;
    const trial = fromDateTimeLocal(trialEnd);
    const expiry = fromDateTimeLocal(expiresAt);
    if (trial === undefined || expiry === undefined) {
      setFormError(labels.orgPolicyInvalidLimitLabel);
      return;
    }
    const defaultModel = defaultModelKey ? parseModelKey(defaultModelKey) : null;
    const clear: string[] = [];
    if (!fundingOverride) clear.push("fundingOverride");
    if (!defaultModel) clear.push("defaultModel");
    if (!restrictModels) clear.push("allowedModels");
    if (!restrictProviders) clear.push("allowedProviders");
    if (!restrictCredentials) clear.push("credentialIds");
    if (!trial) clear.push("trialEnd");
    if (!expiry) clear.push("expiresAt");
    if (!reason.trim()) clear.push("reason");
    if (alert === null) clear.push("alertThresholds");
    const patch: Record<string, unknown> = {
      enabled,
      limits: parsedLimits.value,
      userLimits: parsedUserLimits.value,
      ...(fundingOverride === "platform" || fundingOverride === "tenant"
        ? { fundingOverride }
        : {}),
      ...(defaultModel ? { defaultModel } : {}),
      ...(restrictModels
        ? { allowedModels: selectedModels.map(parseModelKey).filter(Boolean) }
        : {}),
      ...(restrictProviders ? { allowedProviders: selectedProviders } : {}),
      ...(restrictCredentials ? { credentialIds: selectedCredentials } : {}),
      ...(trial ? { trialEnd: trial } : {}),
      ...(expiry ? { expiresAt: expiry } : {}),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
      ...(alert === null ? {} : { alertThresholds: { monthlyTokensPercent: alert } }),
    };
    void catalog.submit({
      action: "savePlatformOrgLlmPolicy",
      params: { orgId, patch, ...(clear.length ? { clear } : {}) },
    });
  };

  return (
    <form
      key={`${orgId}:${loadedAt}`}
      className="space-y-4 rounded-md border p-3"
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
      {policy === null ? (
        <p className="text-xs text-muted-foreground">{labels.orgPolicyNoOverrideLabel}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          <span>{labels.orgPolicyEnableLabel}</span>
        </label>
        <div className="space-y-1">
          <Label>{labels.orgPolicyFundingOverrideLabel}</Label>
          <select
            className={SELECT_CLASS}
            value={fundingOverride}
            onChange={(event) => setFundingOverride(event.target.value)}
          >
            <option value="">{labels.noneLabel}</option>
            {LLM_FUNDING_SOURCES.map((value) => (
              <option key={value} value={value}>
                {fundingText(labels, value)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label>{labels.orgPolicyDefaultModelLabel}</Label>
        <ModelRefSelect
          id={`platform-org-default-model-${orgId}`}
          labels={labels}
          models={selectableModels}
          providers={providers}
          value={defaultModelKey}
          onChange={setDefaultModelKey}
          noneLabel={labels.orgPolicyDefaultModelNoneLabel}
        />
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            id="platform-org-restrict-models"
            type="checkbox"
            checked={restrictModels}
            onChange={(event) => setRestrictModels(event.target.checked)}
          />
          <span>{labels.orgPolicyAllowedModelsRestrictLabel}</span>
        </label>
        <p className="text-xs text-muted-foreground">{labels.orgPolicyAllowedModelsHelper}</p>
        {restrictModels ? (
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
        <label className="flex items-center gap-2 text-sm">
          <input
            id="platform-org-restrict-providers"
            type="checkbox"
            checked={restrictProviders}
            onChange={(event) => setRestrictProviders(event.target.checked)}
          />
          <span>{labels.orgPolicyAllowedProvidersRestrictLabel}</span>
        </label>
        <p className="text-xs text-muted-foreground">{labels.orgPolicyAllowedProvidersHelper}</p>
        {restrictProviders ? (
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
            {providers.map((provider) => (
              <label key={provider.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={selectedProviders.includes(provider.id)}
                  onChange={(event) => toggleProvider(provider.id, event.target.checked)}
                />
                <span>{provider.name}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            id="platform-org-restrict-credentials"
            type="checkbox"
            checked={restrictCredentials}
            onChange={(event) => setRestrictCredentials(event.target.checked)}
          />
          <span>{labels.orgPolicyCredentialIdsRestrictLabel}</span>
        </label>
        {restrictCredentials ? (
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
            {credentials.map((credential) => (
              <label key={credential.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={selectedCredentials.includes(credential.id)}
                  onChange={(event) => toggleCredential(credential.id, event.target.checked)}
                />
                <span>{credentialOptionLabel(labels, credential, providers)}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">{labels.orgPolicyLimitsLabel}</p>
        <LimitsFields
          idPrefix={`platform-org-${orgId}-limits`}
          labels={labels}
          inputs={limits}
          onChange={setLimits}
        />
      </div>
      <div className="space-y-1">
        <Label>{labels.orgPolicyUserLimitsLabel}</Label>
        <textarea
          id="platform-org-user-limits"
          className={TEXTAREA_CLASS}
          value={userLimitsText}
          onChange={(event) => setUserLimitsText(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">{labels.orgPolicyUserLimitsHelper}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label>{labels.orgPolicyTrialEndLabel}</Label>
          <Input
            id="platform-org-trial-end"
            type="datetime-local"
            value={trialEnd}
            onChange={(event) => setTrialEnd(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.orgPolicyExpiresAtLabel}</Label>
          <Input
            id="platform-org-expires-at"
            type="datetime-local"
            value={expiresAt}
            onChange={(event) => setExpiresAt(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.orgPolicyAlertThresholdsLabel}</Label>
          <Input
            id="platform-org-alert-threshold"
            inputMode="numeric"
            value={alertPercent}
            placeholder={labels.policyAlertThresholdPlaceholder}
            onChange={(event) => setAlertPercent(event.target.value)}
          />
        </div>
      </div>
      <div className="space-y-1">
        <Label>{labels.orgPolicyReasonLabel}</Label>
        <Input
          id="platform-org-reason"
          value={reason}
          placeholder={labels.orgPolicyReasonPlaceholder}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={catalog.pending}>
          {catalog.pending ? labels.orgPolicySavingLabel : labels.orgPolicySaveLabel}
        </Button>
        {policy !== null ? (
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={catalog.pending}
            onClick={() => {
              if (window.confirm(labels.orgPolicyDeleteConfirmLabel)) {
                void catalog.submit({
                  action: "deletePlatformOrgLlmPolicy",
                  params: { orgId },
                });
              }
            }}
          >
            {labels.orgPolicyDeleteLabel}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function PlatformLlmAdminBody({ props: labels }: ComponentCtx<PlatformLlmAdminLabels>) {
  const { execute } = useActions();

  const loaded = useStateValue(STATE.loaded) as PlatformLlmLoaded | null | undefined;
  const loading = (useStateValue(STATE.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(STATE.error) as string | null | undefined;
  const notice = useStateValue(STATE.notice) as PlatformLlmNotice | null | undefined;
  const org = useStateValue(STATE.org) as PlatformLlmOrgView | null | undefined;
  const orgLoading = (useStateValue(STATE.orgLoading) as boolean | undefined) ?? false;
  const orgError = useStateValue(STATE.orgError) as string | null | undefined;
  const orgUsage = useStateValue(STATE.orgUsage) as PlatformOrgUsageView | null | undefined;
  const orgUsageLoading = (useStateValue(STATE.orgUsageLoading) as boolean | undefined) ?? false;
  const orgUsageError = useStateValue(STATE.orgUsageError) as string | null | undefined;
  const [selectedOrgId, setSelectedOrgId] = useState(org?.orgId ?? "");
  const effectiveOrgId = org?.orgId ?? selectedOrgId;
  // The loaded org wins over a pending selection, so after a refresh/reload the select always
  // describes the override/effective/usage actually on screen (never a stale org id).
  const orgSelectValue = org?.orgId ?? selectedOrgId;
  // The usage filter is derived from the loaded page; a reload without a filter resets it.
  const usageCredentialId =
    orgUsage && orgUsage.orgId === effectiveOrgId ? (orgUsage.credentialId ?? "") : "";
  const orgs = loaded?.orgs ?? [];

  const chooseOrg = (nextOrgId: string) => {
    setSelectedOrgId(nextOrgId);
    if (nextOrgId) {
      void execute({ action: "loadPlatformOrgLlm", params: { orgId: nextOrgId } });
    }
  };
  const reloadUsage = (nextCredentialId: string) => {
    if (!effectiveOrgId) return;
    void execute({
      action: "reloadPlatformOrgUsage",
      params: {
        orgId: effectiveOrgId,
        ...(nextCredentialId ? { credentialId: nextCredentialId } : {}),
      },
    });
  };
  const refresh = () => {
    // Preserve the selected org across Refresh; the action reloads it (or falls back to the first
    // selectable org when it is no longer selectable).
    void execute({
      action: "loadPlatformLlm",
      params: effectiveOrgId ? { orgId: effectiveOrgId } : {},
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-6">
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
            <Button type="button" size="sm" variant="outline" onClick={refresh}>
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
                disabled={loading}
                onClick={refresh}
              >
                {loading ? labels.refreshingLabel : labels.refreshLabel}
              </Button>
            </div>
            <ProvidersSection
              labels={labels}
              providers={loaded.providers}
              loadedAt={loaded.loadedAt}
            />
            <CredentialsSection
              labels={labels}
              providers={loaded.providers}
              credentials={loaded.credentials}
              models={loaded.models}
              policy={loaded.policy}
              loadedAt={loaded.loadedAt}
            />
            <ModelsSection
              labels={labels}
              providers={loaded.providers}
              models={loaded.models}
              loadedAt={loaded.loadedAt}
            />
            <Card>
              <CardHeader>
                <CardTitle>{labels.policyTitle}</CardTitle>
                <CardDescription>{labels.policyDescription}</CardDescription>
              </CardHeader>
              <CardContent>
                <PlatformPolicyForm
                  key={loaded.loadedAt}
                  labels={labels}
                  policy={loaded.policy}
                  providers={loaded.providers}
                  credentials={loaded.credentials}
                  models={loaded.models}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{labels.orgPolicyTitle}</CardTitle>
                <CardDescription>{labels.orgPolicyDescription}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-64 space-y-1">
                    <Label htmlFor="platform-llm-org">{labels.orgSelectLabel}</Label>
                    <select
                      id="platform-llm-org"
                      className={SELECT_CLASS}
                      value={orgSelectValue}
                      onChange={(event) => chooseOrg(event.target.value)}
                    >
                      <option value="">{labels.orgPolicySelectOrgPlaceholder}</option>
                      {orgs.map((entry) => (
                        <option key={entry.orgId} value={entry.orgId}>
                          {`${entry.slug} (${entry.orgId})`}
                        </option>
                      ))}
                      {selectedOrgId && !orgs.some((entry) => entry.orgId === selectedOrgId) ? (
                        <option value={selectedOrgId}>{selectedOrgId}</option>
                      ) : null}
                    </select>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!orgSelectValue || orgLoading}
                    onClick={() => chooseOrg(orgSelectValue)}
                  >
                    {orgLoading ? labels.orgPolicyLoadingLabel : labels.orgPolicyLoadLabel}
                  </Button>
                </div>
                {orgError ? (
                  <Alert variant="destructive">
                    <AlertDescription>{orgError}</AlertDescription>
                  </Alert>
                ) : null}
                {org && org.orgId === effectiveOrgId ? (
                  <>
                    <OrgOverrideForm
                      key={`${org.orgId}:${org.loadedAt}`}
                      labels={labels}
                      orgId={org.orgId}
                      policy={org.policy}
                      platformPolicy={loaded.policy}
                      providers={loaded.providers}
                      credentials={loaded.credentials}
                      models={loaded.models}
                      loadedAt={org.loadedAt}
                    />
                    <div className="space-y-2 rounded-md border p-3">
                      <p className="text-sm font-medium">{labels.orgEffectiveTitle}</p>
                      <p className="text-xs text-muted-foreground">
                        {labels.orgEffectiveDescription}
                      </p>
                      <div className="grid gap-2 text-sm sm:grid-cols-2">
                        <p>
                          {labels.effectiveFlagsLabel}: {labels.effectiveAllowFallbackLabel} —{" "}
                          {org.effective.allowPlatformFallback ? labels.yesLabel : labels.noLabel}
                        </p>
                        <p>
                          {labels.effectiveFundingOverrideLabel}:{" "}
                          {org.effective.fundingOverride
                            ? fundingText(labels, org.effective.fundingOverride)
                            : labels.noneLabel}
                        </p>
                        <p>
                          {labels.effectivePlatformForcedLabel}:{" "}
                          {org.effective.platformForced ? labels.yesLabel : labels.noLabel}
                        </p>
                        <p>
                          {labels.effectiveOverrideLabel}:{" "}
                          {overrideStateText(labels, org.effective.override.state)}
                        </p>
                        {org.effective.override.expiresAt ? (
                          <p>
                            {labels.effectiveOverrideExpiresAtLabel}:{" "}
                            {org.effective.override.expiresAt}
                          </p>
                        ) : null}
                        {org.effective.override.trialEnd ? (
                          <p>
                            {labels.effectiveOverrideTrialEndLabel}:{" "}
                            {org.effective.override.trialEnd}
                          </p>
                        ) : null}
                      </div>
                      <div className="grid gap-3 md:grid-cols-2">
                        <EffectivePathView
                          labels={labels}
                          title={labels.effectivePlatformPathLabel}
                          path={org.effective.platform}
                          providers={loaded.providers}
                        />
                        <EffectivePathView
                          labels={labels}
                          title={labels.effectiveByokPathLabel}
                          path={org.effective.byok}
                          providers={loaded.providers}
                        />
                      </div>
                    </div>
                  </>
                ) : null}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{labels.orgUsageTitle}</CardTitle>
                <CardDescription>{labels.orgUsageDescription}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {orgUsageError ? (
                  <Alert variant="destructive">
                    <AlertDescription>{orgUsageError}</AlertDescription>
                  </Alert>
                ) : null}
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-64 space-y-1">
                    <Label htmlFor="platform-llm-usage-org">{labels.orgSelectLabel}</Label>
                    <select
                      id="platform-llm-usage-org"
                      className={SELECT_CLASS}
                      value={orgSelectValue}
                      onChange={(event) => chooseOrg(event.target.value)}
                    >
                      <option value="">{labels.orgPolicySelectOrgPlaceholder}</option>
                      {orgs.map((entry) => (
                        <option key={entry.orgId} value={entry.orgId}>
                          {`${entry.slug} (${entry.orgId})`}
                        </option>
                      ))}
                      {selectedOrgId && !orgs.some((entry) => entry.orgId === selectedOrgId) ? (
                        <option value={selectedOrgId}>{selectedOrgId}</option>
                      ) : null}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="platform-llm-usage-credential">
                      {labels.usageCredentialFilterLabel}
                    </Label>
                    <select
                      id="platform-llm-usage-credential"
                      className={SELECT_CLASS}
                      value={usageCredentialId}
                      onChange={(event) => reloadUsage(event.target.value)}
                    >
                      <option value="">{labels.usageCredentialAllLabel}</option>
                      {loaded.credentials.map((credential) => (
                        <option key={credential.id} value={credential.id}>
                          {credentialOptionLabel(labels, credential, loaded.providers)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!effectiveOrgId || orgUsageLoading}
                    onClick={() => reloadUsage(usageCredentialId)}
                  >
                    {orgUsageLoading ? labels.refreshingLabel : labels.refreshLabel}
                  </Button>
                </div>
                {orgUsage && orgUsage.orgId === effectiveOrgId ? (
                  <>
                    <div className="space-y-2 rounded-md border p-3 text-sm">
                      <p>
                        {fillTemplate(labels.usagePeriodTemplate, { period: orgUsage.period })}
                        {" · "}
                        {fillTemplate(labels.usagePageTemplate, {
                          page: formatCount(orgUsage.index + 1),
                        })}
                      </p>
                      <p className="font-medium">
                        {labels.usageSummaryTotalLabel}:{" "}
                        {fillTemplate(labels.usageTotalTemplate, {
                          total: formatCount(orgUsage.summary.total.tokensTotal),
                          runs: formatCount(orgUsage.summary.total.runs),
                          in: formatCount(orgUsage.summary.total.tokensIn),
                          out: formatCount(orgUsage.summary.total.tokensOut),
                        })}
                      </p>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <p className="text-xs font-medium">{labels.usageByCredentialLabel}</p>
                          <BucketList
                            labels={labels}
                            buckets={orgUsage.summary.byCredential}
                            credentials={loaded.credentials}
                          />
                        </div>
                        <div>
                          <p className="text-xs font-medium">{labels.usageByUserLabel}</p>
                          <BucketList
                            labels={labels}
                            buckets={orgUsage.summary.byUser}
                            credentials={loaded.credentials}
                          />
                        </div>
                        <div>
                          <p className="text-xs font-medium">{labels.usageByModelLabel}</p>
                          <BucketList
                            labels={labels}
                            buckets={orgUsage.summary.byModel}
                            credentials={loaded.credentials}
                          />
                        </div>
                        <div>
                          <p className="text-xs font-medium">{labels.usageByFundingLabel}</p>
                          <BucketList
                            labels={labels}
                            buckets={orgUsage.summary.byFunding}
                            credentials={loaded.credentials}
                          />
                        </div>
                      </div>
                    </div>
                    {orgUsage.items.length === 0 ? (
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
                            {orgUsage.items.map((row) => (
                              <tr key={row.id} className="border-b">
                                <td className="py-1 pr-2 text-xs">{row.createdAt}</td>
                                <td className="py-1 pr-2 text-xs">
                                  {row.userId ?? labels.usageUnattributedLabel}
                                </td>
                                <td className="py-1 pr-2 font-mono text-xs">{row.model}</td>
                                <td className="py-1 pr-2 text-xs">
                                  {row.providerId
                                    ? providerNameFor(row.providerId, loaded.providers)
                                    : ""}
                                </td>
                                <td className="py-1 pr-2 text-xs">
                                  {row.credentialId
                                    ? usageBucketLabel(labels, row.credentialId, loaded.credentials)
                                    : labels.usageUnattributedLabel}
                                </td>
                                <td className="py-1 pr-2 text-xs">
                                  {fundingText(labels, row.funding)}
                                </td>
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
                        disabled={orgUsage.index <= 0 || orgUsageLoading}
                        onClick={() => void execute({ action: "previousPlatformOrgUsagePage" })}
                      >
                        {labels.usagePreviousPageLabel}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!orgUsage.nextCursor || orgUsageLoading}
                        onClick={() => void execute({ action: "nextPlatformOrgUsagePage" })}
                      >
                        {labels.usageNextPageLabel}
                      </Button>
                    </div>
                  </>
                ) : null}
              </CardContent>
            </Card>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function PlatformLlmAdmin(props: ComponentCtx<PlatformLlmAdminLabels>) {
  return <PlatformLlmAdminBody {...props} />;
}
