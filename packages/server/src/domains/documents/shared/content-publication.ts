import { baseLocaleOf } from "@noname/documents";
import type {
  ContentLocalePublication,
  ContentPublicationField,
  ContentPublicationSlice,
  ContentPublicationSummary,
  ContentSharedPublication,
  LocalePublicationState,
} from "../../../kernel/documents/ports";
import { noteSwallowed } from "../../../platform/swallowed";

/**
 * Pure localized-publication rules, shared by the content service and every publication store.
 *
 * Keeping these functions free of storage lets the in-memory store used by tests and the Postgres
 * adapter compose and compare the exact same values; the adapter only supplies the SQL reads and
 * the atomic conditional write.
 */

export function canonicalLocale(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return Intl.getCanonicalLocales(trimmed)[0] ?? null;
  } catch (cause) {
    noteSwallowed("documents.content-publication.locale", cause);
    return null;
  }
}

/** Canonical, deduplicated locales in input order; invalid entries are dropped. */
export function canonicalLocaleList(locales: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const locale of locales) {
    const canonical = canonicalLocale(locale);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  return out;
}

/** Structural JSON equality; object key order is irrelevant, `undefined` counts as absent. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => jsonEqual(value, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]));
}

/**
 * The draft value for one locale. Draft locale maps are keyed by whatever spelling was used when
 * they were saved, so matching is canonical (the published side always stores canonical locales).
 */
export function localizedDraftValue(
  draft: Record<string, unknown>,
  fieldKey: string,
  locale: string,
): { present: boolean; value: unknown } {
  const raw = draft[fieldKey];
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { present: false, value: undefined };
  const map = raw as Record<string, unknown>;
  if (Object.hasOwn(map, locale) && map[locale] !== undefined) {
    return { present: true, value: map[locale] };
  }
  const wanted = canonicalLocale(locale) ?? locale;
  for (const [key, value] of Object.entries(map)) {
    if (value === undefined) continue;
    if ((canonicalLocale(key) ?? key) === wanted) return { present: true, value };
  }
  return { present: false, value: undefined };
}

export function findSharedSlice(slices: readonly ContentPublicationSlice[]) {
  return slices.find((slice) => slice.scope === "shared");
}

export function findLocaleSlice(
  slices: readonly ContentPublicationSlice[],
  locale: string,
): ContentPublicationSlice | undefined {
  const wanted = canonicalLocale(locale) ?? locale;
  return slices.find(
    (slice) =>
      slice.scope === "locale" && (canonicalLocale(slice.locale) ?? slice.locale) === wanted,
  );
}

/** Draft locale keys that carry at least one localizable value (canonical). */
export function draftLocalesOf(
  fields: readonly ContentPublicationField[],
  draft: Record<string, unknown>,
): string[] {
  const seen = new Set<string>();
  for (const field of fields) {
    if (!field.isLocalizable) continue;
    const raw = draft[field.key];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    for (const [locale, value] of Object.entries(raw as Record<string, unknown>)) {
      if (value === undefined) continue;
      const canonical = canonicalLocale(locale) ?? locale;
      if (canonical) seen.add(canonical);
    }
  }
  return [...seen];
}

export function buildPublishSlices(
  fields: readonly ContentPublicationField[],
  draft: Record<string, unknown>,
  locales: readonly string[],
): {
  shared: Record<string, unknown>;
  locales: Array<{ locale: string; data: Record<string, unknown> }>;
} {
  const shared: Record<string, unknown> = {};
  for (const field of fields) {
    if (!field.isLocalizable && draft[field.key] !== undefined) {
      shared[field.key] = draft[field.key];
    }
  }
  return {
    shared,
    locales: locales.map((locale) => {
      const data: Record<string, unknown> = {};
      for (const field of fields) {
        if (!field.isLocalizable) continue;
        const value = localizedDraftValue(draft, field.key, locale);
        if (value.present) data[field.key] = value.value;
      }
      return { locale, data };
    }),
  };
}

/** Fields that make a selected locale unpublishable right now, without silently skipping it. */
export function missingRequiredForPublish(
  fields: readonly ContentPublicationField[],
  draft: Record<string, unknown>,
  locales: readonly string[],
): { byLocale: Record<string, string[]>; shared: string[] } {
  const byLocale: Record<string, string[]> = {};
  for (const locale of locales) {
    byLocale[locale] = fields
      .filter(
        (field) =>
          field.isLocalizable &&
          field.required &&
          !localizedDraftValue(draft, field.key, locale).present,
      )
      .map((field) => field.key);
  }
  const shared = fields
    .filter((field) => !field.isLocalizable && field.required && draft[field.key] === undefined)
    .map((field) => field.key);
  return { byLocale, shared };
}

/**
 * Per-locale and shared publication state for an entry, derived from the draft and the published
 * slices. Never derives anything from the row-level `documents.status`.
 */
export function computeContentPublicationSummary(
  fields: readonly ContentPublicationField[],
  draft: Record<string, unknown>,
  revision: number,
  slices: readonly ContentPublicationSlice[],
  enabledLocalesInput: readonly string[],
  defaultLocaleInput: string,
): ContentPublicationSummary {
  const enabled = canonicalLocaleList(enabledLocalesInput);
  const enabledSet = new Set(enabled);
  const defaultLocale = canonicalLocale(defaultLocaleInput) ?? enabled[0] ?? defaultLocaleInput;

  const extra: string[] = [];
  for (const slice of slices) {
    if (slice.scope !== "locale") continue;
    const locale = canonicalLocale(slice.locale) ?? slice.locale;
    if (!enabledSet.has(locale) && !extra.includes(locale)) extra.push(locale);
  }
  for (const locale of draftLocalesOf(fields, draft)) {
    if (!enabledSet.has(locale) && !extra.includes(locale)) extra.push(locale);
  }
  extra.sort();

  const locales: ContentLocalePublication[] = [...enabled, ...extra].map((locale) => {
    const slice = findLocaleSlice(slices, locale);
    const changedFields: string[] = [];
    const missingRequiredFields: string[] = [];
    for (const field of fields) {
      if (!field.isLocalizable) continue;
      const draftValue = localizedDraftValue(draft, field.key, locale);
      const draftRaw = draftValue.present ? draftValue.value : undefined;
      const publishedRaw =
        slice && Object.hasOwn(slice.data, field.key) ? slice.data[field.key] : undefined;
      if (!jsonEqual(draftRaw, publishedRaw)) changedFields.push(field.key);
      if (field.required && !draftValue.present) missingRequiredFields.push(field.key);
    }
    const published = slice !== undefined;
    const hasDraftChanges = changedFields.length > 0;
    const isEnabled = enabledSet.has(locale);
    let state: LocalePublicationState;
    if (!isEnabled) state = "disabled";
    else if (missingRequiredFields.length > 0 && (published || hasDraftChanges)) state = "invalid";
    else if (!published) state = "never_published";
    else if (hasDraftChanges) state = "draft_changes";
    else state = "published";
    return {
      locale,
      enabled: isEnabled,
      state,
      published,
      hasDraftChanges,
      canPublish: isEnabled && missingRequiredFields.length === 0,
      changedFields,
      missingRequiredFields,
      errors: [],
      publishedAt: slice ? slice.publishedAt.toISOString() : null,
      publishedRevision: slice ? slice.sourceVersion : null,
    };
  });

  const sharedSlice = findSharedSlice(slices);
  const sharedData = sharedSlice?.data ?? {};
  const sharedChanged: string[] = [];
  const sharedMissing: string[] = [];
  for (const field of fields) {
    if (field.isLocalizable) continue;
    if (!jsonEqual(draft[field.key], sharedData[field.key])) sharedChanged.push(field.key);
    if (field.required && draft[field.key] === undefined) sharedMissing.push(field.key);
  }
  const shared: ContentSharedPublication = {
    published: sharedSlice !== undefined,
    hasDraftChanges: sharedChanged.length > 0,
    changedFields: sharedChanged,
    missingRequiredFields: sharedMissing,
    errors: [],
    publishedAt: sharedSlice ? sharedSlice.publishedAt.toISOString() : null,
    publishedRevision: sharedSlice ? sharedSlice.sourceVersion : null,
  };

  return { defaultLocale, revision, locales, shared };
}

/**
 * The one composition rule for a public read: shared values come only from the published shared
 * slice, localizable values from the requested published locale slice and then (for missing fields
 * only) the published default-locale slice. The draft map is never a source.
 */
export function composePublishedContent(
  fields: readonly { key: string; isLocalizable: boolean }[],
  slices: readonly ContentPublicationSlice[],
  locale: string,
  defaultLocale: string,
): Record<string, unknown> {
  const baseLocale = baseLocaleOf(locale);
  const base =
    baseLocale && baseLocale !== locale && baseLocale !== defaultLocale
      ? findLocaleSlice(slices, baseLocale)?.data
      : undefined;
  return composePublishedBlobs(fields, {
    shared: findSharedSlice(slices)?.data,
    locale: findLocaleSlice(slices, locale)?.data,
    parent: base,
    fallback: findLocaleSlice(slices, defaultLocale)?.data,
  });
}

/** Composition from already-selected slice payloads: the adapter reads three columns, the memory store three rows. */
export function composePublishedBlobs(
  fields: readonly { key: string; isLocalizable: boolean }[],
  blobs: {
    shared?: Record<string, unknown> | null;
    locale?: Record<string, unknown> | null;
    parent?: Record<string, unknown> | null;
    fallback?: Record<string, unknown> | null;
  },
): Record<string, unknown> {
  const shared = blobs.shared;
  const localeSlice = blobs.locale;
  const parentSlice = blobs.parent;
  const defaultSlice = blobs.fallback;
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.isLocalizable) {
      const value =
        localeSlice && Object.hasOwn(localeSlice, field.key)
          ? localeSlice[field.key]
          : parentSlice && Object.hasOwn(parentSlice, field.key)
            ? parentSlice[field.key]
            : defaultSlice && Object.hasOwn(defaultSlice, field.key)
              ? defaultSlice[field.key]
              : undefined;
      if (value !== undefined) data[field.key] = value;
    } else if (shared && Object.hasOwn(shared, field.key)) {
      const value = shared[field.key];
      if (value !== undefined) data[field.key] = value;
    }
  }
  return data;
}
