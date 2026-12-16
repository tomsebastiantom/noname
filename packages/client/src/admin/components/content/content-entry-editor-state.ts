import type { ContentEntryRow } from "../../../documents/content-entries";
import type { ContentFieldSchema, ContentTypeSchema } from "../../content-entries";
import { emptyValuesForSchema } from "../../../lib/content-entry-values";

/** Values used by one editor view: shared fields plus the active locale's localizable fields. */
export type ContentEditorValues = Record<string, string>;

function canonicalLocale(value: string): string {
  try {
    return Intl.getCanonicalLocales(value)[0] ?? value;
  } catch {
    return value;
  }
}

export function formatDraftValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * Read one localizable draft value. Locale map keys were written with whatever spelling the caller
 * used, so matching is canonical (mirrors server `localizedDraftValue`).
 */
export function draftLocaleValue(
  data: Record<string, unknown>,
  fieldKey: string,
  locale: string,
): { present: boolean; value: unknown } {
  const raw = data[fieldKey];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { present: false, value: undefined };
  }
  const map = raw as Record<string, unknown>;
  if (Object.hasOwn(map, locale) && map[locale] !== undefined) {
    return { present: true, value: map[locale] };
  }
  const wanted = canonicalLocale(locale);
  for (const [key, value] of Object.entries(map)) {
    if (value === undefined) continue;
    if (canonicalLocale(key) === wanted) return { present: true, value };
  }
  return { present: false, value: undefined };
}

/**
 * The editable values for one locale from the raw draft entry. Missing localizable values stay
 * empty (never copied from the fallback) so saving the active locale cannot silently copy another
 * locale's translation into it.
 */
export function editorValuesForLocale(
  entry: Pick<ContentEntryRow, "data"> | null,
  schema: ContentTypeSchema,
  locale: string,
): ContentEditorValues {
  const values = emptyValuesForSchema(schema);
  if (!entry) return values;
  for (const field of schema.fields) {
    if (!Object.hasOwn(values, field.key)) continue;
    if (field.isLocalizable) {
      const current = draftLocaleValue(entry.data, field.key, locale);
      values[field.key] = current.present ? formatDraftValue(current.value) : "";
    } else {
      const raw = entry.data[field.key];
      if (raw !== undefined) values[field.key] = formatDraftValue(raw);
    }
  }
  return values;
}

/**
 * Optional fallback hints for localizable fields with no value in the active locale. The hint is
 * display-only; it never enters the editor values map.
 */
export function localizableFallbackHints(
  entry: Pick<ContentEntryRow, "data"> | null,
  schema: ContentTypeSchema,
  locale: string,
  defaultLocale: string,
): Record<string, { fallbackLocale: string; preview: string }> {
  const hints: Record<string, { fallbackLocale: string; preview: string }> = {};
  if (!entry || !defaultLocale || canonicalLocale(defaultLocale) === canonicalLocale(locale)) {
    return hints;
  }
  for (const field of schema.fields) {
    if (!field.isLocalizable) continue;
    if (draftLocaleValue(entry.data, field.key, locale).present) continue;
    const fallback = draftLocaleValue(entry.data, field.key, defaultLocale);
    hints[field.key] = {
      fallbackLocale: defaultLocale,
      preview: fallback.present ? formatDraftValue(fallback.value) : "",
    };
  }
  return hints;
}

export function valuesEqual(a: ContentEditorValues, b: ContentEditorValues): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if ((a[key] ?? "") !== (b[key] ?? "")) return false;
  }
  return true;
}

export function fieldDisplayName(schema: ContentTypeSchema, key: string): string {
  const field = schema.fields.find((candidate) => candidate.key === key);
  return field?.label?.trim() || key;
}

export type PublishScope = "current" | "selected" | "all";

export type ContentPublication = NonNullable<ContentEntryRow["publication"]>;
export type ContentLocalePublication = ContentPublication["locales"][number];

export interface PublishLocaleRow {
  locale: string;
  enabled: boolean;
  state: ContentLocalePublication["state"];
  published: boolean;
  canPublish: boolean;
  hasDraftChanges: boolean;
  changedFields: string[];
  missingRequiredFields: string[];
  errors: string[];
  /** Selectable in the "Selected locales" scope. Shared changes unlock otherwise unchanged rows. */
  selectable: boolean;
  /** This row has no local changes but is a carrier for pending shared changes. */
  sharedCarrier: boolean;
}

export interface ContentPublishPlan {
  currentLocale: string;
  defaultLocale: string;
  rows: PublishLocaleRow[];
  enabledRows: PublishLocaleRow[];
  disabledRows: PublishLocaleRow[];
  sharedPublished: boolean;
  sharedHasDraftChanges: boolean;
  sharedChangedFields: string[];
  sharedMissingRequiredFields: string[];
  sharedErrors: string[];
  sharedBlocksPublish: boolean;
  anyLocaleChanges: boolean;
  nothingToPublish: boolean;
  defaultScope: PublishScope;
  defaultSelected: string[];
  currentEligible: boolean;
  allEligible: boolean;
}

export function buildPublishPlan(
  publication: ContentPublication,
  currentLocale: string,
): ContentPublishPlan {
  const sharedMissing = publication.shared.missingRequiredFields;
  const sharedErrors = publication.shared.errors;
  const sharedBlocksPublish = sharedMissing.length > 0 || sharedErrors.length > 0;
  const sharedHasDraftChanges = publication.shared.hasDraftChanges;
  const rows: PublishLocaleRow[] = publication.locales.map((locale) => {
    const sharedCarrier =
      sharedHasDraftChanges &&
      !locale.hasDraftChanges &&
      locale.enabled &&
      locale.canPublish &&
      !sharedBlocksPublish;
    const selectable =
      locale.enabled &&
      locale.canPublish &&
      !sharedBlocksPublish &&
      (locale.hasDraftChanges || sharedHasDraftChanges);
    return {
      locale: locale.locale,
      enabled: locale.enabled,
      state: locale.state,
      published: locale.published,
      canPublish: locale.canPublish,
      hasDraftChanges: locale.hasDraftChanges,
      changedFields: [...locale.changedFields],
      missingRequiredFields: [...locale.missingRequiredFields],
      errors: [...locale.errors],
      selectable,
      sharedCarrier,
    };
  });
  const enabledRows = rows.filter((row) => row.enabled);
  const disabledRows = rows.filter((row) => !row.enabled);
  const anyLocaleChanges = rows.some((row) => row.enabled && row.hasDraftChanges);
  const nothingToPublish = !sharedHasDraftChanges && !anyLocaleChanges;
  const currentRow = rows.find((row) => row.locale === currentLocale);
  const currentEligible = Boolean(currentRow?.selectable);
  const allEligible =
    !sharedBlocksPublish &&
    enabledRows.length > 0 &&
    enabledRows.every((row) => row.canPublish) &&
    !nothingToPublish;
  const changedSelectable = rows
    .filter((row) => row.selectable && row.hasDraftChanges)
    .map((row) => row.locale);
  const fallbackSelectable = rows.filter((row) => row.selectable).map((row) => row.locale);
  const defaultSelected = changedSelectable.length > 0 ? changedSelectable : fallbackSelectable;
  return {
    currentLocale,
    defaultLocale: publication.defaultLocale,
    rows,
    enabledRows,
    disabledRows,
    sharedPublished: publication.shared.published,
    sharedHasDraftChanges,
    sharedChangedFields: [...publication.shared.changedFields],
    sharedMissingRequiredFields: [...sharedMissing],
    sharedErrors: [...sharedErrors],
    sharedBlocksPublish,
    anyLocaleChanges,
    nothingToPublish,
    defaultScope: currentEligible ? "current" : "selected",
    defaultSelected,
    currentEligible,
    allEligible,
  };
}

/** Locales a publish request will carry for the chosen scope. `"all"` asks the server to expand. */
export function publishLocalesForScope(
  plan: ContentPublishPlan,
  scope: PublishScope,
  selected: ReadonlySet<string>,
): string[] | "all" | null {
  if (plan.nothingToPublish || plan.sharedBlocksPublish) return null;
  if (scope === "all") return plan.allEligible ? "all" : null;
  if (scope === "current") {
    return plan.currentEligible ? [plan.currentLocale] : null;
  }
  const chosen = plan.rows
    .filter((row) => row.selectable && selected.has(row.locale))
    .map((row) => row.locale);
  return chosen.length > 0 ? chosen : null;
}

/** Locales with unpublished draft changes after a publish response. */
export function remainingDraftLocales(publication: ContentPublication | undefined): string[] {
  if (!publication) return [];
  return publication.locales
    .filter((locale) => locale.enabled && locale.hasDraftChanges)
    .map((locale) => locale.locale);
}

export function isLocalizableField(field: ContentFieldSchema): boolean {
  return field.isLocalizable;
}
