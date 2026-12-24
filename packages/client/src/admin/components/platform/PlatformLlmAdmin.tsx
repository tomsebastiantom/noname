import { useActions, useStateValue } from "@json-render/react";
import type {
  LlmCredentialDto,
  LlmEffectivePath,
  LlmModelDto,
  LlmModelRef,
  LlmPlatformOrgPolicyDto,
  LlmPlatformPolicyDto,
  LlmProviderDto,
  LlmUsageSummaryDto,
} from "@noname/contracts";
import { useState } from "react";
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
  EMPTY_LIMIT_INPUTS,
  fillTemplate,
  formatCount,
  fromDateTimeLocal,
  hasAnyCap,
  type LimitInputs,
  limitInputsFrom,
  limitsFromInputs,
  modelKey,
  modelLabel,
  parseJsonObject,
  parseModelKey,
  providerNameFor,
  sameModelRef,
  toDateTimeLocal,
} from "../integrations/llm-admin-model";

/**
 * Platform `Platform LLM` console (`/admin/platform/llm`, LLM RFC §10).
 *
 * Platform-only (`platform:llm_manage`). Sections: platform providers (retire = status disabled),
 * platform credentials (governance/status/rotate/revoke/test/refresh/default), platform policy,
 * per-org overrides (selectable orgs only; GET/PUT/DELETE; 404 surfaced), effective preview and
 * full-fidelity per-org usage (org id required; raw credential ids allowed).
 */

export type PlatformLlmAdminLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  errorLabel: string;
  retryLabel: string;
  refreshLabel: string;
  refreshingLabel: string;

  noticeProviderCreated: string;
  noticeProviderUpdated: string;
  noticeProviderStatusUpdated: string;
  noticeCredentialCreated: string;
  noticeCredentialUpdated: string;
  noticeCredentialGovernanceUpdated: string;
  noticeCredentialStatusUpdated: string;
  noticeCredentialRotated: string;
  noticeCredentialRevoked: string;
  noticeDefaultCredentialSet: string;
  noticeModelAdded: string;
  noticeModelAvailabilityUpdated: string;
  noticePolicySaved: string;
  noticeOrgPolicySaved: string;
  noticeOrgPolicyDeleted: string;
  noticeModelsRefreshedTemplate: string;
  credentialTestOkTemplate: string;
  credentialTestFailedTemplate: string;

  providersTitle: string;
  providersDescription: string;
  credentialsTitle: string;
  credentialsDescription: string;
  modelsTitle: string;
  modelsDescription: string;
  policyTitle: string;
  policyDescription: string;
  orgPolicyTitle: string;
  orgPolicyDescription: string;
  orgEffectiveTitle: string;
  orgEffectiveDescription: string;
  orgUsageTitle: string;
  orgUsageDescription: string;
  orgSelectLabel: string;

  providerKindLabels: Record<string, string>;
  providerStatusLabels: Record<string, string>;
  fundingLabels: Record<string, string>;
  credentialStatusLabels: Record<string, string>;
  modelSourceLabels: Record<string, string>;
  overrideStateLabels: Record<string, string>;

  limitsSummaryTemplate: string;
  limitsUnlimitedValueLabel: string;
  alertThresholdSummaryTemplate: string;
  alertThresholdsNoneLabel: string;
  yesLabel: string;
  noLabel: string;
  noneLabel: string;
  modelOptionTemplate: string;
  credentialOptionTemplate: string;
  usageBucketTemplate: string;
  usagePeriodTemplate: string;
  usagePageTemplate: string;
  credentialLast4Template: string;
  trialBadgeLabel: string;
  expiresAtLabel: string;
  disabledReasonLabel: string;

  limitMonthlyTokensLabel: string;
  limitRunTokensLabel: string;
  limitRatePerMinuteLabel: string;
  limitConcurrencyLabel: string;
  limitUnlimitedPlaceholder: string;

  providersEmptyLabel: string;
  providerCreateTitle: string;
  providerEditTitle: string;
  providerNameLabel: string;
  providerNamePlaceholder: string;
  providerKindLabel: string;
  providerBaseUrlLabel: string;
  providerBaseUrlPlaceholder: string;
  providerBaseUrlHelper: string;
  providerStatusLabel: string;
  providerCreateLabel: string;
  providerCreatingLabel: string;
  providerSaveLabel: string;
  providerSavingLabel: string;
  providerCancelLabel: string;
  providerEditLabel: string;
  providerRetireLabel: string;
  providerActivateLabel: string;

  credentialsEmptyLabel: string;
  credentialCreateTitle: string;
  credentialLabelLabel: string;
  credentialLabelPlaceholder: string;
  credentialProviderLabel: string;
  credentialProviderPlaceholder: string;
  credentialApiKeyLabel: string;
  credentialApiKeyPlaceholder: string;
  credentialApiKeyHelper: string;
  credentialDefaultBadgeLabel: string;
  credentialDefaultModelLabel: string;
  credentialDefaultModelNoneLabel: string;
  credentialAllowlistRestrictLabel: string;
  credentialAllowlistHelper: string;
  credentialCreateLabel: string;
  credentialCreatingLabel: string;
  credentialSaveLabel: string;
  credentialSavingLabel: string;
  credentialEditLabel: string;
  credentialCancelLabel: string;
  credentialRotateLabel: string;
  credentialRotateKeyLabel: string;
  credentialRotateKeyPlaceholder: string;
  credentialRotateSubmitLabel: string;
  credentialDisableLabel: string;
  credentialEnableLabel: string;
  credentialRevokeLabel: string;
  credentialTestLabel: string;
  credentialRefreshModelsLabel: string;
  credentialRevokeConfirmLabel: string;
  credentialSetDefaultLabel: string;
  credentialGovernanceLabel: string;
  credentialGovernanceSaveLabel: string;
  credentialTrialLabel: string;
  credentialExpiresAtLabel: string;
  credentialDisabledReasonLabel: string;
  credentialDisabledReasonPlaceholder: string;
  credentialLimitsLabel: string;

  modelsEmptyLabel: string;
  modelAddTitle: string;
  modelProviderLabel: string;
  modelProviderPlaceholder: string;
  modelIdLabel: string;
  modelIdPlaceholder: string;
  modelDisplayNameLabel: string;
  modelDisplayNamePlaceholder: string;
  modelAddLabel: string;
  modelAddingLabel: string;
  modelAvailabilityLabel: string;
  modelAvailableLabel: string;
  modelUnavailableLabel: string;
  modelEnableLabel: string;
  modelDisableLabel: string;
  modelSourceLabel: string;

  policyDefaultModelLabel: string;
  policyDefaultModelNoneLabel: string;
  policyDefaultCredentialLabel: string;
  policyDefaultCredentialNoneLabel: string;
  policyAllowedModelsLabel: string;
  policyAllowedModelsRestrictLabel: string;
  policyAllowedProvidersLabel: string;
  policyAllowedProvidersRestrictLabel: string;
  policyLimitDefaultsLabel: string;
  policyHardCapsLabel: string;
  policyUserDefaultsLabel: string;
  policyAlertThresholdsLabel: string;
  policyAlertThresholdsHelper: string;
  policyAlertThresholdPlaceholder: string;
  policySaveLabel: string;
  policySavingLabel: string;
  policyInvalidLimitLabel: string;
  policyOverridesHelper: string;

  orgPolicyEnableLabel: string;
  orgPolicyFundingOverrideLabel: string;
  orgPolicyDefaultModelLabel: string;
  orgPolicyDefaultModelNoneLabel: string;
  orgPolicyAllowedModelsLabel: string;
  orgPolicyAllowedModelsRestrictLabel: string;
  orgPolicyAllowedProvidersLabel: string;
  orgPolicyAllowedProvidersRestrictLabel: string;
  orgPolicyLimitsLabel: string;
  orgPolicyUserLimitsLabel: string;
  orgPolicyUserLimitsHelper: string;
  orgPolicyCredentialIdsLabel: string;
  orgPolicyCredentialIdsRestrictLabel: string;
  orgPolicyTrialEndLabel: string;
  orgPolicyExpiresAtLabel: string;
  orgPolicyReasonLabel: string;
  orgPolicyReasonPlaceholder: string;
  orgPolicyAlertThresholdsLabel: string;
  orgPolicySaveLabel: string;
  orgPolicySavingLabel: string;
  orgPolicyDeleteLabel: string;
  orgPolicyDeleteConfirmLabel: string;
  orgPolicyNoOverrideLabel: string;
  orgPolicySelectOrgPlaceholder: string;
  orgPolicyLoadLabel: string;
  orgPolicyLoadingLabel: string;
  orgPolicyInvalidJsonLabel: string;
  orgPolicyInvalidLimitLabel: string;

  effectivePlatformPathLabel: string;
  effectiveByokPathLabel: string;
  effectiveAvailableLabel: string;
  effectiveUnavailableLabel: string;
  effectiveDefaultModelLabel: string;
  effectiveDefaultModelNoneLabel: string;
  effectiveDefaultCredentialLabel: string;
  effectiveDefaultCredentialNoneLabel: string;
  effectiveLimitsLabel: string;
  effectiveAlertThresholdsLabel: string;
  effectiveOverrideLabel: string;
  effectiveAllowFallbackLabel: string;
  effectiveFundingOverrideLabel: string;
  effectivePlatformForcedLabel: string;
  effectiveFlagsLabel: string;
  effectiveAllowedModelsLabel: string;

  usageCredentialFilterLabel: string;
  usageCredentialAllLabel: string;
  usagePlatformBucketLabel: string;
  usageUnattributedLabel: string;
  usageNextPageLabel: string;
  usagePreviousPageLabel: string;
  usageSummaryTotalLabel: string;
  usageTotalTemplate: string;
  usageByCredentialLabel: string;
  usageByUserLabel: string;
  usageByModelLabel: string;
  usageByFundingLabel: string;
  usageWhenColumnLabel: string;
  usageUserColumnLabel: string;
  usageModelColumnLabel: string;
  usageProviderColumnLabel: string;
  usageCredentialColumnLabel: string;
  usageFundingColumnLabel: string;
  usageTokensColumnLabel: string;
  usageEmptyLabel: string;
};

const STATE = ADMIN_STATE.platformLlm;
const SELECT_CLASS =
  "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm";
const TEXTAREA_CLASS =
  "flex min-h-24 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs";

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

function limitsSummary(labels: Labels, limits: LlmLimitsLike | null | undefined): string {
  const value = (cap: number | null | undefined) =>
    cap == null ? labels.limitsUnlimitedValueLabel : formatCount(cap);
  return fillTemplate(labels.limitsSummaryTemplate, {
    monthly: value(limits?.monthlyTokens),
    run: value(limits?.runTokens),
    rate: value(limits?.ratePerMinute),
    concurrency: value(limits?.concurrency),
  });
}

type LlmLimitsLike = {
  monthlyTokens?: number | null;
  runTokens?: number | null;
  ratePerMinute?: number | null;
  concurrency?: number | null;
};

function alertSummary(
  labels: Labels,
  thresholds: { monthlyTokensPercent: number | null } | null | undefined,
): string {
  if (thresholds?.monthlyTokensPercent == null) return labels.alertThresholdsNoneLabel;
  return fillTemplate(labels.alertThresholdSummaryTemplate, {
    percent: formatCount(thresholds.monthlyTokensPercent),
  });
}

function modelRefsKey(refs: LlmModelRef[]): string[] {
  return refs.map(modelKey);
}

function normalizeModelRefs(value: unknown[]): LlmModelRef[] {
  return value
    .map((entry) => (typeof entry === "string" ? parseModelKey(entry) : null))
    .filter((entry): entry is LlmModelRef => entry !== null);
}

function LimitsFields({
  labels,
  inputs,
  onChange,
}: {
  labels: Labels;
  inputs: LimitInputs;
  onChange: (next: LimitInputs) => void;
}) {
  const fields: Array<[keyof LimitInputs, string]> = [
    ["monthlyTokens", labels.limitMonthlyTokensLabel],
    ["runTokens", labels.limitRunTokensLabel],
    ["ratePerMinute", labels.limitRatePerMinuteLabel],
    ["concurrency", labels.limitConcurrencyLabel],
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map(([field, label]) => (
        <div key={field} className="space-y-1">
          <Label>{label}</Label>
          <Input
            inputMode="numeric"
            value={inputs[field]}
            placeholder={labels.limitUnlimitedPlaceholder}
            onChange={(event) => onChange({ ...inputs, [field]: event.target.value })}
          />
        </div>
      ))}
    </div>
  );
}

function ModelPicker({
  labels,
  models,
  providers,
  selected,
  onChange,
  emptyLabel,
}: {
  labels: Labels;
  models: LlmModelDto[];
  providers: LlmProviderDto[];
  selected: string[];
  onChange: (next: string[]) => void;
  emptyLabel: string;
}) {
  const known = new Set(models.map((model) => modelKey(model)));
  const extras = selected.filter((key) => !known.has(key));
  const toggle = (key: string, checked: boolean) => {
    onChange(
      checked ? [...new Set([...selected, key])] : selected.filter((entry) => entry !== key),
    );
  };
  return (
    <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2">
      {models.length === 0 ? <p className="text-xs text-muted-foreground">{emptyLabel}</p> : null}
      {models.map((model) => {
        const key = modelKey(model);
        return (
          <label key={key} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(key)}
              onChange={(event) => toggle(key, event.target.checked)}
            />
            <span>
              {fillTemplate(labels.modelOptionTemplate, {
                label: modelLabel(model, model.modelId),
                provider: providerNameFor(model.providerId, providers),
              })}
            </span>
          </label>
        );
      })}
      {extras.map((key) => (
        <label key={key} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked onChange={(event) => toggle(key, event.target.checked)} />
          <span>{key}</span>
        </label>
      ))}
    </div>
  );
}

function ModelRefSelect({
  labels,
  models,
  providers,
  value,
  onChange,
  noneLabel,
}: {
  labels: Labels;
  models: LlmModelDto[];
  providers: LlmProviderDto[];
  value: string;
  onChange: (next: string) => void;
  noneLabel: string;
}) {
  const valueRef = value ? parseModelKey(value) : null;
  const known = models.some((model) => sameModelRef(valueRef, model));
  return (
    <select
      className={SELECT_CLASS}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{noneLabel}</option>
      {models.map((model) => {
        const key = modelKey(model);
        return (
          <option key={key} value={key}>
            {fillTemplate(labels.modelOptionTemplate, {
              label: modelLabel(model, model.modelId),
              provider: providerNameFor(model.providerId, providers),
            })}
          </option>
        );
      })}
      {value && !known ? <option value={value}>{value}</option> : null}
    </select>
  );
}

function CredentialOptionText({
  labels,
  credential,
  providers,
}: {
  labels: Labels;
  credential: LlmCredentialDto;
  providers: LlmProviderDto[];
}) {
  return (
    <>
      {fillTemplate(labels.credentialOptionTemplate, {
        label: credential.label,
        provider: providerNameFor(credential.providerId, providers),
        funding: labels.fundingLabels[credential.funding] ?? credential.funding,
        last4: credential.last4 ? `••••${credential.last4}` : "",
      })}
    </>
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
  const editing = provider !== null;
  const submit = () => {
    if (!name.trim()) return;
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
      {catalog.error ? (
        <Alert variant="destructive">
          <AlertDescription>{catalog.error}</AlertDescription>
        </Alert>
      ) : null}
      <p className="text-sm font-medium">
        {editing ? labels.providerEditTitle : labels.providerCreateTitle}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label>{labels.providerNameLabel}</Label>
          <Input
            value={name}
            placeholder={labels.providerNamePlaceholder}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.providerKindLabel}</Label>
          <select
            className={SELECT_CLASS}
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            {Object.keys(labels.providerKindLabels).map((value) => (
              <option key={value} value={value}>
                {labels.providerKindLabels[value] ?? value}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>{labels.providerBaseUrlLabel}</Label>
          <Input
            value={baseUrl}
            placeholder={labels.providerBaseUrlPlaceholder}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">{labels.providerBaseUrlHelper}</p>
        </div>
        {editing ? (
          <div className="space-y-1">
            <Label>{labels.providerStatusLabel}</Label>
            <select
              className={SELECT_CLASS}
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              {Object.keys(labels.providerStatusLabels).map((value) => (
                <option key={value} value={value}>
                  {labels.providerStatusLabels[value] ?? value}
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
                        {labels.providerKindLabels[provider.kind] ?? provider.kind}
                      </span>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                        {labels.providerStatusLabels[provider.status] ?? provider.status}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">{provider.baseUrl ?? ""}</p>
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
  const submit = () => {
    setFormError(null);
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
        ...(restrict ? { modelAllowlist: normalizeModelRefs(selected) } : {}),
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
          <Label>{labels.credentialProviderLabel}</Label>
          <select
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
          <Label>{labels.credentialLabelLabel}</Label>
          <Input
            value={label}
            placeholder={labels.credentialLabelPlaceholder}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>{labels.credentialApiKeyLabel}</Label>
          <Input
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
            labels={labels}
            models={models}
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
          <LimitsFields labels={labels} inputs={limits} onChange={setLimits} />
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
            models={models}
            providers={providers}
            selected={selected}
            onChange={setSelected}
            emptyLabel={labels.modelsEmptyLabel}
          />
        ) : null}
      </div>
      <Button
        type="submit"
        size="sm"
        disabled={catalog.pending || !providerId || !label.trim() || apiKey.trim().length < 8}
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
          ...(restrict ? { modelAllowlist: normalizeModelRefs(selected) } : {}),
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
              {labels.fundingLabels[credential.funding] ?? credential.funding}
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
              {labels.credentialStatusLabels[credential.status] ?? credential.status}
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
              {fillTemplate(labels.modelOptionTemplate, {
                label: credential.defaultModel.modelId,
                provider: providerNameFor(credential.defaultModel.providerId, providers),
              })}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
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
          {credential.status !== "revoked" ? (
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
      {mode === "edit" ? (
        <div key={`edit:${credential.id}:${loadedAt}`} className="space-y-3 rounded-md border p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>{labels.credentialLabelLabel}</Label>
              <Input value={label} onChange={(event) => setLabel(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>{labels.credentialDefaultModelLabel}</Label>
              <ModelRefSelect
                labels={labels}
                models={models}
                providers={providers}
                value={defaultModelKey}
                onChange={setDefaultModelKey}
                noneLabel={labels.credentialDefaultModelNoneLabel}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label>{labels.credentialLimitsLabel}</Label>
            <LimitsFields labels={labels} inputs={limits} onChange={setLimits} />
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
                models={models}
                providers={providers}
                selected={selected}
                onChange={setSelected}
                emptyLabel={labels.modelsEmptyLabel}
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
      {mode === "governance" ? (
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
      {mode === "rotate" ? (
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
            disabled={catalog.pending || apiKey.trim().length < 8}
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
          ? fillTemplate(labels.credentialTestOkTemplate, {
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
                {models.map((model) => (
                  <tr key={model.id} className="border-b">
                    <td className="py-1 pr-2">{providerNameFor(model.providerId, providers)}</td>
                    <td className="py-1 pr-2 font-mono text-xs">{model.modelId}</td>
                    <td className="py-1 pr-2">{model.displayName ?? ""}</td>
                    <td className="py-1 pr-2">
                      {labels.modelSourceLabels[model.source] ?? model.source}
                    </td>
                    <td className="py-1 pr-2">
                      {model.available ? labels.modelAvailableLabel : labels.modelUnavailableLabel}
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
    let alert: number | null = null;
    const alertText = alertPercent.trim();
    if (alertText !== "") {
      if (!/^\d+$/.test(alertText) || Number(alertText) < 1 || Number(alertText) > 100) {
        setFormError(labels.policyInvalidLimitLabel);
        return;
      }
      alert = Number(alertText);
    }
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
      ...(restrictModels ? { allowedModels: normalizeModelRefs(selectedModels) } : {}),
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
            labels={labels}
            models={models}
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
                <CredentialOptionText
                  labels={labels}
                  credential={credential}
                  providers={providers}
                />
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
            models={models}
            providers={providers}
            selected={selectedModels}
            onChange={setSelectedModels}
            emptyLabel={labels.modelsEmptyLabel}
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
          <LimitsFields labels={labels} inputs={limitDefaults} onChange={setLimitDefaults} />
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">{labels.policyHardCapsLabel}</p>
          <LimitsFields labels={labels} inputs={hardCaps} onChange={setHardCaps} />
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">{labels.policyUserDefaultsLabel}</p>
          <LimitsFields labels={labels} inputs={userDefaults} onChange={setUserDefaults} />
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
  providers,
  credentials,
  models,
  loadedAt,
}: {
  labels: Labels;
  orgId: string;
  policy: LlmPlatformOrgPolicyDto | null;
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
    let alert: number | null = null;
    const alertText = alertPercent.trim();
    if (alertText !== "") {
      if (!/^\d+$/.test(alertText) || Number(alertText) < 1 || Number(alertText) > 100) {
        setFormError(labels.orgPolicyInvalidLimitLabel);
        return;
      }
      alert = Number(alertText);
    }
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
      ...(restrictModels ? { allowedModels: normalizeModelRefs(selectedModels) } : {}),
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
            {Object.keys(labels.fundingLabels).map((value) => (
              <option key={value} value={value}>
                {labels.fundingLabels[value] ?? value}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label>{labels.orgPolicyDefaultModelLabel}</Label>
        <ModelRefSelect
          labels={labels}
          models={models}
          providers={providers}
          value={defaultModelKey}
          onChange={setDefaultModelKey}
          noneLabel={labels.orgPolicyDefaultModelNoneLabel}
        />
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={restrictModels}
            onChange={(event) => setRestrictModels(event.target.checked)}
          />
          <span>{labels.orgPolicyAllowedModelsRestrictLabel}</span>
        </label>
        {restrictModels ? (
          <ModelPicker
            labels={labels}
            models={models}
            providers={providers}
            selected={selectedModels}
            onChange={setSelectedModels}
            emptyLabel={labels.modelsEmptyLabel}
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
          <span>{labels.orgPolicyAllowedProvidersRestrictLabel}</span>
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
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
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
                <span>
                  <CredentialOptionText
                    labels={labels}
                    credential={credential}
                    providers={providers}
                  />
                </span>
              </label>
            ))}
          </div>
        ) : null}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">{labels.orgPolicyLimitsLabel}</p>
        <LimitsFields labels={labels} inputs={limits} onChange={setLimits} />
      </div>
      <div className="space-y-1">
        <Label>{labels.orgPolicyUserLimitsLabel}</Label>
        <textarea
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
            type="datetime-local"
            value={trialEnd}
            onChange={(event) => setTrialEnd(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.orgPolicyExpiresAtLabel}</Label>
          <Input
            type="datetime-local"
            value={expiresAt}
            onChange={(event) => setExpiresAt(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label>{labels.orgPolicyAlertThresholdsLabel}</Label>
          <Input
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

function EffectivePathView({
  labels,
  title,
  path,
  providers,
}: {
  labels: Labels;
  title: string;
  path: LlmEffectivePath;
  providers: LlmProviderDto[];
}) {
  return (
    <div className="space-y-1 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{title}</span>
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
          {path.available ? labels.effectiveAvailableLabel : labels.effectiveUnavailableLabel}
        </span>
        {!path.available && path.unavailableCode ? (
          <span className="font-mono text-xs text-muted-foreground">{path.unavailableCode}</span>
        ) : null}
      </div>
      {!path.available && path.unavailableReason ? (
        <p className="text-xs text-muted-foreground">{path.unavailableReason}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {labels.effectiveDefaultModelLabel}:{" "}
        {path.defaultModel
          ? fillTemplate(labels.modelOptionTemplate, {
              label: path.defaultModel.modelId,
              provider: providerNameFor(path.defaultModel.providerId, providers),
            })
          : labels.effectiveDefaultModelNoneLabel}
      </p>
      <p className="text-xs text-muted-foreground">
        {labels.effectiveDefaultCredentialLabel}:{" "}
        {path.defaultCredentialId ?? labels.effectiveDefaultCredentialNoneLabel}
      </p>
      <p className="text-xs text-muted-foreground">
        {labels.effectiveAllowedModelsLabel}: {formatCount(path.allowedModels.length)}
      </p>
      <p className="text-xs text-muted-foreground">
        {labels.effectiveLimitsLabel}: {limitsSummary(labels, path.limits)}
      </p>
      <p className="text-xs text-muted-foreground">
        {labels.effectiveAlertThresholdsLabel}: {alertSummary(labels, path.alertThresholds)}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Per-org usage
// ---------------------------------------------------------------------------

function usageBucketLabel(
  labels: Labels,
  key: string | null,
  credentials: LlmCredentialDto[],
): string {
  if (key === null) return labels.usageUnattributedLabel;
  if (key === "platform") return labels.usagePlatformBucketLabel;
  return credentials.find((credential) => credential.id === key)?.label ?? key;
}

function BucketList({
  labels,
  buckets,
  credentials,
}: {
  labels: Labels;
  buckets: LlmUsageSummaryDto["byCredential"];
  credentials: LlmCredentialDto[];
}) {
  if (buckets.length === 0) return null;
  return (
    <ul className="space-y-1 text-xs text-muted-foreground">
      {buckets.map((bucket) => (
        <li key={bucket.key ?? "none"}>
          {fillTemplate(labels.usageBucketTemplate, {
            key: usageBucketLabel(labels, bucket.key, credentials),
            total: formatCount(bucket.tokensTotal),
            runs: formatCount(bucket.runs),
          })}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Body + page wrapper
// ---------------------------------------------------------------------------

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
  const [usageCredentialId, setUsageCredentialId] = useState(orgUsage?.credentialId ?? "");
  const effectiveOrgId = org?.orgId ?? selectedOrgId;
  const orgSelectValue = selectedOrgId || org?.orgId || "";
  const orgs = loaded?.orgs ?? [];

  const chooseOrg = (nextOrgId: string) => {
    setSelectedOrgId(nextOrgId);
    setUsageCredentialId("");
    if (nextOrgId) {
      void execute({ action: "loadPlatformOrgLlm", params: { orgId: nextOrgId } });
    }
  };
  const reloadUsage = () => {
    if (!effectiveOrgId) return;
    void execute({
      action: "reloadPlatformOrgUsage",
      params: {
        orgId: effectiveOrgId,
        ...(usageCredentialId ? { credentialId: usageCredentialId } : {}),
      },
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
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void execute({ action: "loadPlatformLlm" })}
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
                disabled={loading}
                onClick={() => void execute({ action: "loadPlatformLlm" })}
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
                    disabled={!selectedOrgId || orgLoading}
                    onClick={() => chooseOrg(selectedOrgId)}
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
                            ? (labels.fundingLabels[org.effective.fundingOverride] ??
                              org.effective.fundingOverride)
                            : labels.noneLabel}
                        </p>
                        <p>
                          {labels.effectivePlatformForcedLabel}:{" "}
                          {org.effective.platformForced ? labels.yesLabel : labels.noLabel}
                        </p>
                        <p>
                          {labels.effectiveOverrideLabel}:{" "}
                          {labels.overrideStateLabels[org.effective.override.state] ??
                            org.effective.override.state}
                        </p>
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
                      onChange={(event) => setUsageCredentialId(event.target.value)}
                    >
                      <option value="">{labels.usageCredentialAllLabel}</option>
                      {loaded.credentials.map((credential) => (
                        <option key={credential.id} value={credential.id}>
                          <CredentialOptionText
                            labels={labels}
                            credential={credential}
                            providers={loaded.providers}
                          />
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!effectiveOrgId || orgUsageLoading}
                    onClick={reloadUsage}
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
                                  {labels.fundingLabels[row.funding] ?? row.funding}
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
