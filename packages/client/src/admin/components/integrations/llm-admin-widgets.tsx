import type {
  LlmCredentialDto,
  LlmEffectiveLimits,
  LlmEffectivePath,
  LlmLimits,
  LlmModelRef,
  LlmUsageBucket,
} from "@noname/contracts";
import { useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import {
  fillTemplate,
  formatCount,
  type LimitInputs,
  type ModelChoice,
  modelLabel,
  modelRefLabel,
  parseModelKey,
  providerNameFor,
  sameModelRef,
} from "./llm-admin-model";

/**
 * Shared primitives for the tenant AI & LLM console and the platform LLM console.
 *
 * Both components carry the same flat label keys for these widgets (the schema-derived label types
 * make that structural match compile-checked); keeping the markup here stops the two consoles from
 * drifting into two slightly different pickers, limit grids or effective-policy panels.
 */

export const SELECT_CLASS =
  "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm";
export const TEXTAREA_CLASS =
  "flex min-h-24 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs";

export type LlmLimitsLike = {
  monthlyTokens?: number | null;
  runTokens?: number | null;
  ratePerMinute?: number | null;
  concurrency?: number | null;
};

export type LimitLabelProps = {
  limitMonthlyTokensLabel: string;
  limitRunTokensLabel: string;
  limitRatePerMinuteLabel: string;
  limitConcurrencyLabel: string;
  limitUnlimitedPlaceholder: string;
};

export type LimitsSummaryLabels = {
  limitsSummaryTemplate: string;
  limitsUnlimitedValueLabel: string;
};

export type AlertSummaryLabels = {
  alertThresholdSummaryTemplate: string;
  alertThresholdsNoneLabel: string;
};

export type ModelOptionLabels = {
  modelOptionTemplate: string;
  modelsEmptyLabel: string;
  modelSearchPlaceholder: string;
  modelPageFirstLabel: string;
  modelPagePreviousLabel: string;
  modelPageNextLabel: string;
  modelPageLastLabel: string;
  modelPageTemplate: string;
  modelSelectedCountTemplate: string;
  modelsNoMatchesLabel: string;
};

export type PageLabels = Pick<
  ModelOptionLabels,
  | "modelPageFirstLabel"
  | "modelPagePreviousLabel"
  | "modelPageNextLabel"
  | "modelPageLastLabel"
  | "modelPageTemplate"
>;

export const MODEL_PICKER_PAGE_SIZE = 20;

/** First / Previous / Page N of Y / Next / Last pager for model pickers and the Models table. */
export function ModelPager({
  labels,
  page,
  pageCount,
  onPage,
}: {
  labels: PageLabels;
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
}) {
  if (pageCount <= 1) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={page <= 0}
        onClick={() => onPage(0)}
      >
        {labels.modelPageFirstLabel}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={page <= 0}
        onClick={() => onPage(page - 1)}
      >
        {labels.modelPagePreviousLabel}
      </Button>
      <span className="text-xs text-muted-foreground">
        {fillTemplate(labels.modelPageTemplate, {
          page: formatCount(page + 1),
          pages: formatCount(pageCount),
        })}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={page >= pageCount - 1}
        onClick={() => onPage(page + 1)}
      >
        {labels.modelPageNextLabel}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={page >= pageCount - 1}
        onClick={() => onPage(pageCount - 1)}
      >
        {labels.modelPageLastLabel}
      </Button>
    </div>
  );
}

export type EffectiveLabels = {
  modelOptionTemplate: string;
  noneLabel: string;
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
  effectiveAllowedModelsLabel: string;
  limitsSummaryTemplate: string;
  limitsUnlimitedValueLabel: string;
  alertThresholdSummaryTemplate: string;
  alertThresholdsNoneLabel: string;
};

export type UsageBucketLabels = {
  usageBucketTemplate: string;
  usageUnattributedLabel: string;
  usagePlatformBucketLabel: string;
};

export type CredentialOptionLabelProps = {
  credentialOptionTemplate: string;
  credentialLast4Template: string;
  fundingPlatformLabel?: string;
  fundingTenantLabel?: string;
};

export function limitsSummary(
  labels: LimitsSummaryLabels,
  limits: LlmLimits | LlmEffectiveLimits | LlmLimitsLike | null | undefined,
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

export function alertSummary(
  labels: AlertSummaryLabels,
  thresholds: { monthlyTokensPercent: number | null } | null | undefined,
): string {
  if (thresholds?.monthlyTokensPercent == null) return labels.alertThresholdsNoneLabel;
  return fillTemplate(labels.alertThresholdSummaryTemplate, {
    percent: formatCount(thresholds.monthlyTokensPercent),
  });
}

export function modelRefsKey(refs: LlmModelRef[]): string[] {
  return refs.map((ref) => JSON.stringify([ref.providerId, ref.modelId]));
}

export function credentialOptionLabel(
  labels: CredentialOptionLabelProps,
  credential: LlmCredentialDto,
  providers: ReadonlyArray<{ id: string; name: string }>,
): string {
  return fillTemplate(labels.credentialOptionTemplate, {
    label: credential.label,
    provider: providerNameFor(credential.providerId, providers),
    funding:
      credential.funding === "platform"
        ? labels.fundingPlatformLabel || credential.funding
        : labels.fundingTenantLabel || credential.funding,
    last4: credential.last4
      ? fillTemplate(labels.credentialLast4Template, { last4: credential.last4 })
      : "",
  });
}

/** Four optional numeric cap inputs; `idPrefix` keeps every form's DOM ids unique on the page. */
export function LimitsFields({
  idPrefix,
  labels,
  inputs,
  onChange,
}: {
  idPrefix: string;
  labels: LimitLabelProps;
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
          <Label htmlFor={`${idPrefix}-${field}`}>{label}</Label>
          <Input
            id={`${idPrefix}-${field}`}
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

/**
 * Searchable, paged checkbox list of models. Stored refs that are no longer in the catalogue stay
 * selected (a save must not silently drop them), and search/page changes never alter the selection;
 * `models` may already be narrowed to the platform allowlist or a provider's fetched models.
 */
export function ModelPicker({
  labels,
  models,
  providers,
  selected,
  onChange,
  selectAllLabel,
}: {
  labels: ModelOptionLabels;
  models: ReadonlyArray<ModelChoice>;
  providers: ReadonlyArray<{ id: string; name: string }>;
  selected: string[];
  onChange: (next: string[]) => void;
  /** Optional "select all" checkbox over the currently filtered rows. */
  selectAllLabel?: string;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const known = new Set(models.map((model) => JSON.stringify([model.providerId, model.modelId])));
  const selectedKeys = [...new Set(selected)];
  const rows: Array<{ key: string; model: ModelChoice }> = models.map((model) => ({
    key: JSON.stringify([model.providerId, model.modelId]),
    model,
  }));
  for (const key of selectedKeys) {
    if (known.has(key)) continue;
    const ref = parseModelKey(key);
    rows.push({
      key,
      model: ref
        ? { providerId: ref.providerId, modelId: ref.modelId, displayName: null }
        : { providerId: "", modelId: key, displayName: null },
    });
  }
  const query = search.trim().toLowerCase();
  const filtered = query
    ? rows.filter(({ model }) =>
        [model.modelId, model.displayName ?? "", providerNameFor(model.providerId, providers)]
          .join(" ")
          .toLowerCase()
          .includes(query),
      )
    : rows;
  const pageCount = Math.ceil(filtered.length / MODEL_PICKER_PAGE_SIZE);
  const safePage = Math.min(page, Math.max(0, pageCount - 1));
  const visible = filtered.slice(
    safePage * MODEL_PICKER_PAGE_SIZE,
    safePage * MODEL_PICKER_PAGE_SIZE + MODEL_PICKER_PAGE_SIZE,
  );
  const toggle = (key: string, checked: boolean) => {
    onChange(
      checked ? [...new Set([...selected, key])] : selected.filter((entry) => entry !== key),
    );
  };
  const filteredKeys = filtered.map(({ key }) => key);
  const allFilteredSelected =
    filteredKeys.length > 0 && filteredKeys.every((key) => selected.includes(key));
  const toggleAll = (checked: boolean) => {
    const next = new Set(selected);
    for (const key of filteredKeys) {
      if (checked) next.add(key);
      else next.delete(key);
    }
    onChange([...next]);
  };
  return (
    <div data-model-picker="" className="space-y-2 rounded-md border p-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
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
        <span className="text-xs text-muted-foreground">
          {fillTemplate(labels.modelSelectedCountTemplate, {
            count: formatCount(selectedKeys.length),
          })}
        </span>
      </div>
      {selectAllLabel ? (
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={allFilteredSelected}
            disabled={filteredKeys.length === 0}
            onChange={(event) => toggleAll(event.target.checked)}
          />
          <span>{selectAllLabel}</span>
        </label>
      ) : null}
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">{labels.modelsEmptyLabel}</p>
      ) : null}
      {rows.length > 0 && filtered.length === 0 ? (
        <p className="text-xs text-muted-foreground">{labels.modelsNoMatchesLabel}</p>
      ) : null}
      <div className="space-y-1">
        {visible.map(({ key, model }) => (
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
        ))}
      </div>
      <ModelPager labels={labels} page={safePage} pageCount={pageCount} onPage={setPage} />
    </div>
  );
}

export function ModelRefSelect({
  id,
  labels,
  models,
  providers,
  value,
  onChange,
  noneLabel,
}: {
  id: string;
  labels: { modelOptionTemplate: string };
  models: ReadonlyArray<ModelChoice>;
  providers: ReadonlyArray<{ id: string; name: string }>;
  value: string;
  onChange: (next: string) => void;
  noneLabel: string;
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
      <option value="">{noneLabel}</option>
      {models.map((model) => {
        const key = JSON.stringify([model.providerId, model.modelId]);
        return (
          <option key={key} value={key}>
            {fillTemplate(labels.modelOptionTemplate, {
              label: modelLabel(model, model.modelId),
              provider: providerNameFor(model.providerId, providers),
            })}
          </option>
        );
      })}
      {value && !known ? (
        <option value={value}>
          {valueRef
            ? fillTemplate(labels.modelOptionTemplate, {
                label: valueRef.modelId,
                provider: providerNameFor(valueRef.providerId, providers),
              })
            : value}
        </option>
      ) : null}
    </select>
  );
}

/** One effective-policy path: availability, defaults, allowed models (by name) and caps. */
export function EffectivePathView({
  labels,
  title,
  path,
  providers,
}: {
  labels: EffectiveLabels;
  title: string;
  path: LlmEffectivePath;
  providers: ReadonlyArray<{ id: string; name: string }>;
}) {
  const allowedModels =
    path.allowedModels.length === 0
      ? labels.noneLabel
      : path.allowedModels
          .map((ref) => modelRefLabel(labels.modelOptionTemplate, ref, providers))
          .join(", ");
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
          ? modelRefLabel(labels.modelOptionTemplate, path.defaultModel, providers)
          : labels.effectiveDefaultModelNoneLabel}
      </p>
      <p className="text-xs text-muted-foreground">
        {labels.effectiveDefaultCredentialLabel}:{" "}
        {path.defaultCredentialId ?? labels.effectiveDefaultCredentialNoneLabel}
      </p>
      <p className="text-xs text-muted-foreground">
        {labels.effectiveAllowedModelsLabel}: {allowedModels}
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

export function usageBucketLabel(
  labels: Pick<UsageBucketLabels, "usageUnattributedLabel" | "usagePlatformBucketLabel">,
  key: string | null,
  credentials: ReadonlyArray<{ id: string; label: string }>,
): string {
  if (key === null) return labels.usageUnattributedLabel;
  if (key === "platform") return labels.usagePlatformBucketLabel;
  return credentials.find((credential) => credential.id === key)?.label ?? key;
}

export function BucketList({
  labels,
  buckets,
  credentials,
}: {
  labels: UsageBucketLabels;
  buckets: LlmUsageBucket[];
  credentials: ReadonlyArray<{ id: string; label: string }>;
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
