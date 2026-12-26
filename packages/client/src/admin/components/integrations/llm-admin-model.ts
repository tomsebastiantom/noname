import type {
  LlmCredentialDto,
  LlmLimits,
  LlmModelDto,
  LlmModelRef,
  LlmUsageSummaryDto,
} from "@noname/contracts";
import {
  LLM_ALERT_THRESHOLD_PERCENT_MAX,
  LLM_ALERT_THRESHOLD_PERCENT_MIN,
  LLM_API_KEY_MIN_LENGTH,
} from "@noname/contracts";

/**
 * Pure form model for the tenant AI & LLM console and the platform LLM console.
 *
 * No fetch, no copy: the components render labels from their flat props; this module only translates
 * between the wire shapes and the string state of form inputs. `null` on the wire means "no cap";
 * a blank input is the same thing, so blank → `null` (never 0, which would deny every run).
 */

export interface LimitInputs {
  monthlyTokens: string;
  runTokens: string;
  ratePerMinute: string;
  concurrency: string;
}

export const EMPTY_LIMIT_INPUTS: LimitInputs = {
  monthlyTokens: "",
  runTokens: "",
  ratePerMinute: "",
  concurrency: "",
};

export function limitInputsFrom(
  limits: Partial<Record<keyof LlmLimits, number | null | undefined>> | null | undefined,
): LimitInputs {
  return {
    monthlyTokens: limits?.monthlyTokens == null ? "" : String(limits.monthlyTokens),
    runTokens: limits?.runTokens == null ? "" : String(limits.runTokens),
    ratePerMinute: limits?.ratePerMinute == null ? "" : String(limits.ratePerMinute),
    concurrency: limits?.concurrency == null ? "" : String(limits.concurrency),
  };
}

export type ParsedLimit = { ok: true; value: number | null } | { ok: false };

/** A blank cap is `null` (unlimited); digits are a non-negative integer; anything else is invalid. */
export function parseLimitInput(raw: string): ParsedLimit {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) return { ok: false };
  return { ok: true, value };
}

export type ParsedLimits = { ok: true; value: LlmLimits } | { ok: false; field: keyof LimitInputs };

export function limitsFromInputs(inputs: LimitInputs): ParsedLimits {
  const out: LlmLimits = {};
  const fields: Array<keyof LimitInputs> = [
    "monthlyTokens",
    "runTokens",
    "ratePerMinute",
    "concurrency",
  ];
  for (const field of fields) {
    const parsed = parseLimitInput(inputs[field]);
    if (!parsed.ok) return { ok: false, field };
    out[field] = parsed.value;
  }
  return { ok: true, value: out };
}

export function hasAnyCap(inputs: LimitInputs): boolean {
  return Object.values(inputs).some((value) => value.trim() !== "");
}

export type ParsedJsonObject = { ok: true; value: Record<string, unknown> } | { ok: false };

/** Blank text is an empty object (no changes); a non-object or malformed JSON is a typed form error. */
export function parseJsonObject(text: string): ParsedJsonObject {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: {} };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false };
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

export function modelKey(ref: { providerId: string; modelId: string }): string {
  return JSON.stringify([ref.providerId, ref.modelId]);
}

export function parseModelKey(key: string): LlmModelRef | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [providerId, modelId] = parsed;
    if (typeof providerId !== "string" || typeof modelId !== "string") return null;
    if (!providerId || !modelId) return null;
    return { providerId, modelId };
  } catch {
    return null;
  }
}

export function sameModelRef(
  left: LlmModelRef | null | undefined,
  right: LlmModelRef | null | undefined,
): boolean {
  if (!left || !right) return false;
  return left.providerId === right.providerId && left.modelId === right.modelId;
}

export function modelLabel(
  model: Pick<LlmModelDto, "modelId" | "displayName">,
  fallback: string,
): string {
  return model.displayName || model.modelId || fallback;
}

/** The fields the model pickers and default selects actually read from a catalogue row. */
export type ModelChoice = Pick<LlmModelDto, "providerId" | "modelId" | "displayName">;

/**
 * D-041: the one available-only catalogue list every picker/default (tenant and platform) offers.
 * An admin-disabled or vanished row is never offered here. Stored refs outside this list stay
 * visible/selected in `ModelPicker`/`ModelRefSelect` (they append unknown selected refs) and can
 * be unchecked, so saving never silently drops a stored reference; the server remains the
 * validator (it rejects unavailable refs on save).
 */
export function availableModelChoices(models: ReadonlyArray<LlmModelDto>): ModelChoice[] {
  return models
    .filter((model) => model.available)
    .map((model) => ({
      providerId: model.providerId,
      modelId: model.modelId,
      displayName: model.displayName,
    }));
}

/**
 * Provider-scoped choices for the Add API key form: the provider's live catalogue plus the models a
 * draft key just reported. A provider can rename a model or return a model the catalogue has not
 * fetched yet; the picker must show what the key can actually use, not only the catalogue's stale
 * rows. Catalogue rows win on a model-id collision (they carry the stored display name).
 */
export function providerModelChoices(
  providerId: string,
  catalogue: ReadonlyArray<ModelChoice>,
  fetched: ReadonlyArray<{ modelId: string; displayName: string | null }>,
): ModelChoice[] {
  const seen = new Set(catalogue.map((model) => model.modelId));
  const rows: ModelChoice[] = catalogue.map((model) => ({
    providerId: model.providerId,
    modelId: model.modelId,
    displayName: model.displayName,
  }));
  for (const model of fetched) {
    if (seen.has(model.modelId)) continue;
    seen.add(model.modelId);
    rows.push({ providerId, modelId: model.modelId, displayName: model.displayName });
  }
  return rows;
}

export type CredentialRemaining =
  | { kind: "unlimited" }
  | { kind: "unknown" }
  | { kind: "remaining"; tokens: number };

/**
 * Remaining monthly tokens for a BYOK credential: the smaller of the credential's own cap and the
 * org policy cap minus what that credential spent in the **unfiltered org-scope** usage summary.
 *
 * The summary must never be the filtered/`own` usage view: a partial view would make every key look
 * unspent. When at least one layer caps the key but the unfiltered summary is unavailable (load
 * failure), the answer is `unknown` — not "full cap".
 */
export function credentialRemainingFromSummary(
  credential: LlmCredentialDto,
  orgMonthlyCap: number | null | undefined,
  summary: LlmUsageSummaryDto | null | undefined,
): CredentialRemaining {
  const credentialCap = credential.limits.monthlyTokens ?? null;
  const orgCap = orgMonthlyCap ?? null;
  const caps = [credentialCap, orgCap].filter((value): value is number => value !== null);
  if (caps.length === 0) return { kind: "unlimited" };
  if (!summary) return { kind: "unknown" };
  const cap = Math.min(...caps);
  const used =
    summary.byCredential.find((bucket) => bucket.key === credential.id)?.tokensTotal ?? 0;
  return { kind: "remaining", tokens: Math.max(0, cap - used) };
}

/** Alert threshold input: blank → `null` (clear), an integer inside the contract bounds → number. */
export function parseAlertPercent(raw: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  if (value < LLM_ALERT_THRESHOLD_PERCENT_MIN || value > LLM_ALERT_THRESHOLD_PERCENT_MAX) {
    return { ok: false };
  }
  return { ok: true, value };
}

/** A draft key is acceptable client-side only when it meets the contract's minimum length. */
export function isValidApiKey(raw: string | undefined): boolean {
  return (raw ?? "").trim().length >= LLM_API_KEY_MIN_LENGTH;
}

/** ISO → `datetime-local` input value (`YYYY-MM-DDTHH:mm` in local time). */
export function toDateTimeLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** `datetime-local` input → ISO, or `null` when empty; `undefined` when unparseable. */
export function fromDateTimeLocal(value: string): string | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

/** Human-friendly count for usage labels; a plain number string, never a locale guess. */
export function formatCount(value: number): string {
  return String(value);
}

export function providerNameFor(
  providerId: string,
  providers: ReadonlyArray<{ id: string; name: string }>,
): string {
  return providers.find((provider) => provider.id === providerId)?.name ?? providerId;
}

/**
 * Human label for a known enum value. Current specs require non-empty copy, so there is no
 * raw-value fallback here; only an unknown future enum value falls back (the `*Text` switch
 * defaults). An unvalidated/missing label fails fast here rather than silently rendering a token.
 */
export function enumLabel(label: string): string {
  return label.trim();
}

/** The flattened enum-label prop set shared by both LLM consoles (required by the catalog schema). */
export interface EnumLabelSet {
  providerKindOpenaiCompatibleLabel: string;
  providerKindAnthropicLabel: string;
  providerScopePlatformLabel: string;
  providerScopeOrgLabel: string;
  providerStatusActiveLabel: string;
  providerStatusDisabledLabel: string;
  fundingPlatformLabel: string;
  fundingTenantLabel: string;
  credentialStatusActiveLabel: string;
  credentialStatusDisabledLabel: string;
  credentialStatusRevokedLabel: string;
  modelSourceFetchedLabel: string;
  modelSourceManualLabel: string;
  overrideStateNoneLabel: string;
  overrideStateActiveLabel: string;
  overrideStateDisabledLabel: string;
  overrideStateExpiredLabel: string;
  overrideStateTrialExpiredLabel: string;
  usageScopeOrgLabel: string;
  usageScopeOwnLabel: string;
}

export function providerKindText(
  labels: Pick<EnumLabelSet, "providerKindOpenaiCompatibleLabel" | "providerKindAnthropicLabel">,
  kind: string,
): string {
  switch (kind) {
    case "openai_compatible":
      return enumLabel(labels.providerKindOpenaiCompatibleLabel);
    case "anthropic":
      return enumLabel(labels.providerKindAnthropicLabel);
    default:
      return kind;
  }
}

export function providerScopeText(
  labels: Pick<EnumLabelSet, "providerScopePlatformLabel" | "providerScopeOrgLabel">,
  scope: string,
): string {
  switch (scope) {
    case "platform":
      return enumLabel(labels.providerScopePlatformLabel);
    case "org":
      return enumLabel(labels.providerScopeOrgLabel);
    default:
      return scope;
  }
}

export function providerStatusText(
  labels: Pick<EnumLabelSet, "providerStatusActiveLabel" | "providerStatusDisabledLabel">,
  status: string,
): string {
  switch (status) {
    case "active":
      return enumLabel(labels.providerStatusActiveLabel);
    case "disabled":
      return enumLabel(labels.providerStatusDisabledLabel);
    default:
      return status;
  }
}

export function fundingText(
  labels: Pick<EnumLabelSet, "fundingPlatformLabel" | "fundingTenantLabel">,
  funding: string,
): string {
  switch (funding) {
    case "platform":
      return enumLabel(labels.fundingPlatformLabel);
    case "tenant":
      return enumLabel(labels.fundingTenantLabel);
    default:
      return funding;
  }
}

export function credentialStatusText(
  labels: Pick<
    EnumLabelSet,
    "credentialStatusActiveLabel" | "credentialStatusDisabledLabel" | "credentialStatusRevokedLabel"
  >,
  status: string,
): string {
  switch (status) {
    case "active":
      return enumLabel(labels.credentialStatusActiveLabel);
    case "disabled":
      return enumLabel(labels.credentialStatusDisabledLabel);
    case "revoked":
      return enumLabel(labels.credentialStatusRevokedLabel);
    default:
      return status;
  }
}

export function modelSourceText(
  labels: Pick<EnumLabelSet, "modelSourceFetchedLabel" | "modelSourceManualLabel">,
  source: string,
): string {
  switch (source) {
    case "fetched":
      return enumLabel(labels.modelSourceFetchedLabel);
    case "manual":
      return enumLabel(labels.modelSourceManualLabel);
    default:
      return source;
  }
}

export function overrideStateText(
  labels: Pick<
    EnumLabelSet,
    | "overrideStateNoneLabel"
    | "overrideStateActiveLabel"
    | "overrideStateDisabledLabel"
    | "overrideStateExpiredLabel"
    | "overrideStateTrialExpiredLabel"
  >,
  state: string,
): string {
  switch (state) {
    case "none":
      return enumLabel(labels.overrideStateNoneLabel);
    case "active":
      return enumLabel(labels.overrideStateActiveLabel);
    case "disabled":
      return enumLabel(labels.overrideStateDisabledLabel);
    case "expired":
      return enumLabel(labels.overrideStateExpiredLabel);
    case "trial_expired":
      return enumLabel(labels.overrideStateTrialExpiredLabel);
    default:
      return state;
  }
}

export function usageScopeText(
  labels: Pick<EnumLabelSet, "usageScopeOrgLabel" | "usageScopeOwnLabel">,
  scope: string,
): string {
  switch (scope) {
    case "org":
      return enumLabel(labels.usageScopeOrgLabel);
    case "own":
      return enumLabel(labels.usageScopeOwnLabel);
    default:
      return scope;
  }
}

export const MODEL_TABLE_PAGE_SIZE = 25;

export type ProviderOption = { id: string; name: string };

export interface ModelCatalogueView {
  /** Providers that currently have at least one model (the only values the filter select offers). */
  providersWithModels: ProviderOption[];
  /** The effective provider filter: an option that vanished resets to `""` (All providers). */
  providerFilter: string;
  filtered: LlmModelDto[];
  pageCount: number;
  page: number;
  visible: LlmModelDto[];
}

/**
 * D-042: the shared catalogue view used by both the tenant and platform Models tables. Searches
 * `modelId`, `displayName` and the provider name; filters by provider; resets a provider filter
 * whose option vanished; pages at 25 rows. The callers keep the query in state and render the
 * normalized `providerFilter` back into the select.
 */
export function modelCatalogueView(
  models: ReadonlyArray<LlmModelDto>,
  providers: ReadonlyArray<ProviderOption>,
  query: { search: string; providerFilter: string; page: number },
): ModelCatalogueView {
  const providersWithModels = providers.filter((provider) =>
    models.some((model) => model.providerId === provider.id),
  );
  const providerFilter = providersWithModels.some(
    (provider) => provider.id === query.providerFilter,
  )
    ? query.providerFilter
    : "";
  const needle = query.search.trim().toLowerCase();
  const filtered = models.filter((model) => {
    if (providerFilter && model.providerId !== providerFilter) return false;
    if (!needle) return true;
    return [model.modelId, model.displayName ?? "", providerNameFor(model.providerId, providers)]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  });
  const pageCount = Math.ceil(filtered.length / MODEL_TABLE_PAGE_SIZE);
  const page = Math.min(
    Math.max(0, Math.floor(Number.isFinite(query.page) ? query.page : 0)),
    Math.max(0, pageCount - 1),
  );
  return {
    providersWithModels,
    providerFilter,
    filtered,
    pageCount,
    page,
    visible: filtered.slice(
      page * MODEL_TABLE_PAGE_SIZE,
      page * MODEL_TABLE_PAGE_SIZE + MODEL_TABLE_PAGE_SIZE,
    ),
  };
}

/** Fill `{name}` placeholders from a flat copy template held in a label prop. */
export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? "");
}

/** One model reference rendered with its provider name (for effective-policy lists). */
export function modelRefLabel(
  template: string,
  ref: LlmModelRef,
  providers: ReadonlyArray<{ id: string; name: string }>,
): string {
  return fillTemplate(template, {
    label: ref.modelId,
    provider: providerNameFor(ref.providerId, providers),
  });
}
