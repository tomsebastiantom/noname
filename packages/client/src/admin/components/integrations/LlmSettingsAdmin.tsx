import { useActions, useStateValue } from "@json-render/react";
import type {
  LlmCredentialDto,
  LlmEffectiveLimits,
  LlmEffectivePath,
  LlmLimits,
  LlmModelDto,
  LlmModelRef,
  LlmOrgPolicyDto,
  LlmProviderDto,
  LlmUsageSummaryDto,
} from "@noname/contracts";
import { useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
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
  LlmMemberPolicyView,
  LlmNotice,
  LlmTestResultView,
  LlmUsageView,
} from "../../../core/actions/llm";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import {
  credentialRemainingMonthly,
  EMPTY_LIMIT_INPUTS,
  fillTemplate,
  formatCount,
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
} from "./llm-admin-model";

/**
 * Tenant `Admin → Settings → Integrations → AI & LLM` console (LLM RFC §6.4/§8/§10).
 *
 * Spec-driven: the component carries no copy and calls no API — every string is a flat label prop
 * from the layout seed and every request goes through catalog actions in `core/actions/llm.ts`.
 * `:orgId` on the LLM routes is the store slug (`requireStoreSlug()` inside the data layer).
 *
 * Sections: providers, BYOK credentials, models, org policy + alert thresholds, per-member policy,
 * effective policy and usage. Editable drafts are keyed by `loaded.loadedAt`, so a mutation reload
 * re-seeds every form from the server's answer.
 */

export type LlmSettingsAdminLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  errorLabel: string;
  retryLabel: string;
  refreshLabel: string;
  refreshingLabel: string;

  noticeProviderCreated: string;
  noticeProviderUpdated: string;
  noticeCredentialCreated: string;
  noticeCredentialUpdated: string;
  noticeCredentialRotated: string;
  noticeCredentialDisabled: string;
  noticeCredentialEnabled: string;
  noticeCredentialRevoked: string;
  noticeModelAdded: string;
  noticeModelAvailabilityUpdated: string;
  noticePolicySaved: string;
  noticeMemberPolicySaved: string;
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
  memberPolicyTitle: string;
  memberPolicyDescription: string;
  effectiveTitle: string;
  effectiveDescription: string;
  usageTitle: string;
  usageDescription: string;

  providerKindLabels: Record<string, string>;
  providerScopeLabels: Record<string, string>;
  providerStatusLabels: Record<string, string>;
  fundingLabels: Record<string, string>;
  credentialStatusLabels: Record<string, string>;
  modelSourceLabels: Record<string, string>;
  overrideStateLabels: Record<string, string>;
  usageScopeLabels: Record<string, string>;

  limitsSummaryTemplate: string;
  limitsUnlimitedValueLabel: string;
  alertThresholdSummaryTemplate: string;
  alertThresholdsNoneLabel: string;
  yesLabel: string;
  noLabel: string;
  noneLabel: string;
  modelOptionTemplate: string;
  credentialOptionTemplate: string;
  memberOptionTemplate: string;
  usageBucketTemplate: string;
  usagePeriodTemplate: string;
  usagePageTemplate: string;
  credentialRemainingTemplate: string;
  credentialLast4Template: string;

  limitMonthlyTokensLabel: string;
  limitRunTokensLabel: string;
  limitRatePerMinuteLabel: string;
  limitConcurrencyLabel: string;
  limitUnlimitedPlaceholder: string;

  providersEmptyLabel: string;
  providerPlatformManagedLabel: string;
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
  credentialAllowlistLabel: string;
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
  credentialTestingLabel: string;
  credentialRefreshModelsLabel: string;
  credentialRefreshingLabel: string;
  credentialRevokeConfirmLabel: string;
  credentialLimitsLabel: string;
  credentialRemainingLabel: string;
  credentialUnlimitedRemainingLabel: string;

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
  modelPlatformReadOnlyLabel: string;
  modelSourceLabel: string;

  policyAllowFallbackLabel: string;
  policyAllowFallbackHelper: string;
  policyDefaultModelLabel: string;
  policyDefaultModelNoneLabel: string;
  policyDefaultCredentialLabel: string;
  policyDefaultCredentialNoneLabel: string;
  policyDefaultCredentialPerProviderLabel: string;
  policyDefaultCredentialPerProviderHelper: string;
  policyAllowedModelsLabel: string;
  policyAllowedModelsRestrictLabel: string;
  policyAllowedModelsHelper: string;
  policyLimitsLabel: string;
  policyUserDefaultsLabel: string;
  policyAlertThresholdsLabel: string;
  policyAlertThresholdsHelper: string;
  policyAlertThresholdPlaceholder: string;
  policyAgentTypeOverridesLabel: string;
  policyChannelOverridesLabel: string;
  policyOverridesHelper: string;
  policySaveLabel: string;
  policySavingLabel: string;
  policyInvalidJsonLabel: string;
  policyInvalidLimitLabel: string;

  memberUserLabel: string;
  memberUserPlaceholder: string;
  memberLoadLabel: string;
  memberLoadingLabel: string;
  memberNoPolicyLabel: string;
  memberLimitsLabel: string;
  memberAllowedModelsLabel: string;
  memberAllowedModelsRestrictLabel: string;
  memberDefaultModelLabel: string;
  memberDefaultModelNoneLabel: string;
  memberDefaultCredentialLabel: string;
  memberDefaultCredentialNoneLabel: string;
  memberSaveLabel: string;
  memberSavingLabel: string;
  memberHintLabel: string;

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

  usageScopeLabel: string;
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

const STATE = ADMIN_STATE.integrations.llm;
const SELECT_CLASS =
  "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm";
const TEXTAREA_CLASS =
  "flex min-h-24 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs";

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
    case "modelAvailabilityUpdated":
      return labels.noticeModelAvailabilityUpdated;
    case "policySaved":
      return labels.noticePolicySaved;
    case "memberPolicySaved":
      return labels.noticeMemberPolicySaved;
    case "modelsRefreshed":
      return fillTemplate(labels.noticeModelsRefreshedTemplate, {
        fetched: formatCount(notice.fetched),
        markedUnavailable: formatCount(notice.markedUnavailable),
      });
  }
}

function limitsSummary(
  labels: Labels,
  limits: LlmLimits | LlmEffectiveLimits | null | undefined,
): string {
  const value = (cap: number | null | undefined) =>
    cap == null ? labels.limitsUnlimitedValueLabel : formatCount(cap);
  return fillTemplate(labels.limitsSummaryTemplate, {
    monthly: value(limits?.monthlyTokens),
    run: value(limits?.runTokens),
    rate: value(limits?.ratePerMinute),
    concurrency: value(limits?.concurrency),
  });
}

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

// ---------------------------------------------------------------------------
// Shared field blocks
// ---------------------------------------------------------------------------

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
          <Label htmlFor={`limit-${field}`}>{label}</Label>
          <Input
            id={`limit-${field}`}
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
}: {
  labels: Labels;
  models: LlmModelDto[];
  providers: LlmProviderDto[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const known = new Set(models.map((model) => modelKey(model)));
  // Stored refs that are no longer in the catalogue stay selected: a save must not silently drop them.
  const extras = selected.filter((key) => !known.has(key));
  const toggle = (key: string, checked: boolean) => {
    onChange(
      checked ? [...new Set([...selected, key])] : selected.filter((entry) => entry !== key),
    );
  };
  return (
    <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2">
      {models.length === 0 ? (
        <p className="text-xs text-muted-foreground">{labels.modelsEmptyLabel}</p>
      ) : null}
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
  id,
  labels,
  models,
  providers,
  value,
  onChange,
  noneLabel,
  placeholder,
}: {
  id: string;
  labels: Labels;
  models: LlmModelDto[];
  providers: LlmProviderDto[];
  value: string;
  onChange: (next: string) => void;
  noneLabel: string;
  placeholder?: string;
}) {
  const valueRef = value ? parseModelKey(value) : null;
  const known = models.some((model) => sameModelRef(valueRef, model));
  return (
    <select
      id={id}
      className={SELECT_CLASS}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{placeholder ?? noneLabel}</option>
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
          {fillTemplate(labels.credentialOptionTemplate, {
            label: credential.label,
            provider: providerNameFor(credential.providerId, providers),
            funding: labels.fundingLabels[credential.funding] ?? credential.funding,
            last4: credential.last4 ? `••••${credential.last4}` : "",
          })}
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
  const [editingId, setEditingId] = useState<string | null>(null);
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
                        {labels.providerScopeLabels[provider.scope] ?? provider.scope}
                      </span>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                        {labels.providerStatusLabels[provider.status] ?? provider.status}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {provider.scope === "platform"
                        ? labels.providerPlatformManagedLabel
                        : (provider.baseUrl ?? labels.providerPlatformManagedLabel)}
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
  const [providerId, setProviderId] = useState("");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [defaultModelKey, setDefaultModelKey] = useState("");
  const [restrict, setRestrict] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [limits, setLimits] = useState<LimitInputs>(EMPTY_LIMIT_INPUTS);
  const [formError, setFormError] = useState<string | null>(null);
  const submit = () => {
    setFormError(null);
    const parsed = limitsFromInputs(limits);
    if (!parsed.ok) {
      setFormError(labels.policyInvalidLimitLabel);
      return;
    }
    const defaultModel = defaultModelKey ? parseModelKey(defaultModelKey) : null;
    void catalog.submit({
      action: "createLlmCredential",
      params: {
        providerId,
        label: label.trim(),
        apiKey: apiKey.trim(),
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
                {`${provider.name} · ${labels.providerScopeLabels[provider.scope] ?? provider.scope}`}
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
            id="llm-credential-create-default-model"
            labels={labels}
            models={models}
            providers={providers}
            value={defaultModelKey}
            onChange={setDefaultModelKey}
            noneLabel={labels.credentialDefaultModelNoneLabel}
          />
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
  usage,
  models,
  providers,
  orgMonthlyCap,
  loadedAt,
}: {
  labels: Labels;
  credential: LlmCredentialDto;
  policy: LlmOrgPolicyDto;
  usage: LlmUsageView | null | undefined;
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
  const remaining = credentialRemainingMonthly(credential, orgMonthlyCap, usage ?? null);
  const isDefault = policy.defaultCredentialId === credential.id;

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
              {labels.fundingLabels[credential.funding] ?? credential.funding}
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
              {labels.credentialStatusLabels[credential.status] ?? credential.status}
            </span>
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
          <p className="text-xs text-muted-foreground">
            {labels.credentialRemainingLabel}:{" "}
            {remaining === null
              ? labels.credentialUnlimitedRemainingLabel
              : fillTemplate(labels.credentialRemainingTemplate, {
                  remaining: formatCount(remaining),
                })}
          </p>
          {credential.defaultModel ? (
            <p className="text-xs text-muted-foreground">
              {labels.credentialDefaultModelLabel}:{" "}
              {fillTemplate(labels.modelOptionTemplate, {
                label: `${credential.defaultModel.modelId}`,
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
          {credential.status !== "revoked" ? (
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
        </div>
      </div>

      {testResult && testResult.credentialId === credential.id ? (
        <Alert variant={testResult.ok ? "default" : "destructive"}>
          <AlertDescription>
            {testResult.ok
              ? fillTemplate(labels.credentialTestOkTemplate, {
                  count: formatCount(testResult.modelCount),
                  latency: formatCount(testResult.latencyMs ?? 0),
                })
              : fillTemplate(labels.credentialTestFailedTemplate, {
                  error: testResult.error ?? "",
                })}
          </AlertDescription>
        </Alert>
      ) : null}

      {editing ? (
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

      {rotating ? (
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
  usage,
  loadedAt,
}: {
  labels: Labels;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
  policy: LlmOrgPolicyDto;
  usage: LlmUsageView | null | undefined;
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
                usage={usage}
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
  const orgProviders = providers.filter((provider) => provider.scope === "org");
  const orgProviderIds = new Set(orgProviders.map((provider) => provider.id));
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
                {models.map((model) => {
                  const orgOwned = orgProviderIds.has(model.providerId);
                  return (
                    <tr key={model.id} className="border-b">
                      <td className="py-1 pr-2">{providerNameFor(model.providerId, providers)}</td>
                      <td className="py-1 pr-2 font-mono text-xs">{model.modelId}</td>
                      <td className="py-1 pr-2">{model.displayName ?? ""}</td>
                      <td className="py-1 pr-2">
                        {labels.modelSourceLabels[model.source] ?? model.source}
                      </td>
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
                            {model.available ? labels.modelDisableLabel : labels.modelEnableLabel}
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
            models={models}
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
            models={models}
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
              <Label>
                {`${provider.name} · ${labels.providerScopeLabels[provider.scope] ?? provider.scope}`}
              </Label>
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
          <LimitsFields labels={labels} inputs={limits} onChange={setLimits} />
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">{labels.policyUserDefaultsLabel}</p>
          <LimitsFields labels={labels} inputs={userDefaults} onChange={setUserDefaults} />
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
  loadedAt,
}: {
  labels: Labels;
  policy: LlmOrgPolicyDto;
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
  loadedAt: number;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.policyTitle}</CardTitle>
        <CardDescription>{labels.policyDescription}</CardDescription>
      </CardHeader>
      <CardContent>
        <PolicyForm
          key={loadedAt}
          labels={labels}
          policy={policy}
          providers={providers}
          credentials={credentials}
          models={models}
        />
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
        <LimitsFields labels={labels} inputs={limits} onChange={setLimits} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label>{labels.memberDefaultModelLabel}</Label>
          <ModelRefSelect
            id={`llm-member-default-model-${userId}`}
            labels={labels}
            models={models}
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
            models={models}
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
  providers,
  credentials,
  models,
}: {
  labels: Labels;
  members: LlmConsoleLoaded["members"];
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
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-64 space-y-1">
            <Label htmlFor="llm-member-user">{labels.memberUserLabel}</Label>
            <select
              id="llm-member-user"
              className={SELECT_CLASS}
              value={userId}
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
          <MemberPolicyForm
            key={`${memberPolicy.userId}:${memberPolicy.loadedAt}`}
            labels={labels}
            userId={memberPolicy.userId}
            memberPolicy={memberPolicy}
            providers={providers}
            credentials={credentials}
            models={models}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Effective policy
// ---------------------------------------------------------------------------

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
              ? (labels.fundingLabels[effective.fundingOverride] ?? effective.fundingOverride)
              : labels.noneLabel}
          </p>
          <p>
            {labels.effectivePlatformForcedLabel}:{" "}
            {effective.platformForced ? labels.yesLabel : labels.noLabel}
          </p>
          <p>
            {labels.effectiveOverrideLabel}:{" "}
            {labels.overrideStateLabels[effective.override.state] ?? effective.override.state}
            {effective.override.reason ? ` — ${effective.override.reason}` : ""}
          </p>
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

// ---------------------------------------------------------------------------
// Usage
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
  const [scope, setScope] = useState<"org" | "own">(usage?.scope ?? "org");
  const [credentialId, setCredentialId] = useState(usage?.credentialId ?? "");

  const reload = (nextScope: "org" | "own", nextCredentialId: string) => {
    setScope(nextScope);
    setCredentialId(nextCredentialId);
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
              {Object.keys(labels.usageScopeLabels).map((value) => (
                <option key={value} value={value}>
                  {labels.usageScopeLabels[value] ?? value}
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
                  {fillTemplate(labels.credentialOptionTemplate, {
                    label: credential.label,
                    provider: providerNameFor(credential.providerId, providers),
                    funding: labels.fundingLabels[credential.funding] ?? credential.funding,
                    last4: credential.last4 ? `••••${credential.last4}` : "",
                  })}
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
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <p className="text-xs font-medium">{labels.usageByCredentialLabel}</p>
                  <BucketList
                    labels={labels}
                    buckets={usage.summary.byCredential}
                    credentials={credentials}
                  />
                </div>
                <div>
                  <p className="text-xs font-medium">{labels.usageByUserLabel}</p>
                  <BucketList
                    labels={labels}
                    buckets={usage.summary.byUser}
                    credentials={credentials}
                  />
                </div>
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
  const catalog = useCatalogSubmit();

  const loaded = useStateValue(STATE.loaded) as LlmConsoleLoaded | null | undefined;
  const loading = (useStateValue(STATE.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(STATE.error) as string | null | undefined;
  const notice = useStateValue(STATE.notice) as LlmNotice | null | undefined;
  const usage = useStateValue(STATE.usage) as LlmUsageView | null | undefined;
  const loadingRefreshing = useStateValue(STATE.loading) as boolean | undefined;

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
                onClick={() => void execute({ action: "loadLlmSettings" })}
              >
                {loadingRefreshing ? labels.refreshingLabel : labels.refreshLabel}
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
              usage={usage}
              loadedAt={loaded.loadedAt}
            />
            <ModelsSection
              labels={labels}
              providers={loaded.providers}
              models={loaded.models}
              loadedAt={loaded.loadedAt}
            />
            <PolicySection
              labels={labels}
              policy={loaded.policy}
              providers={loaded.providers}
              credentials={loaded.credentials}
              models={loaded.models}
              loadedAt={loaded.loadedAt}
            />
            <MemberPolicySection
              labels={labels}
              members={loaded.members}
              providers={loaded.providers}
              credentials={loaded.credentials}
              models={loaded.models}
            />
            <EffectiveSection
              labels={labels}
              effective={loaded.effective}
              providers={loaded.providers}
            />
            <UsageSection
              labels={labels}
              usage={usage}
              credentials={loaded.credentials}
              providers={loaded.providers}
            />
          </>
        ) : null}
        {catalog.error ? (
          <Alert variant="destructive">
            <AlertDescription>{catalog.error}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function LlmSettingsAdmin(props: ComponentCtx<LlmSettingsAdminLabels>) {
  const write = useAdminRouteState("integrations");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <LlmSettingsAdminBody {...props} />
    </AdminWriteScope>
  );
}
