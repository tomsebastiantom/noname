/**
 * Localized form copy — the one place that decides which string a locale sees.
 *
 * Extracted from `forms.ts` so `form-logic.ts` can describe a condition as a sentence without importing the
 * contract module that imports it (a runtime cycle). Answers are never localized; this is about the *questions*.
 */

/**
 * Copy that may be localized: a plain string is the same in every locale, a map is keyed by locale
 * (`{ "en": "Email", "fr": "Courriel" }`). Answers are never localized — this is about the questions.
 */
export type LocalizedText = string | Record<string, string>;

/** The label for a locale, falling back to the base language, then any locale that has text. */
export function resolveFieldLabel(
  label: LocalizedText | undefined,
  locale: string | undefined,
  fallbackLocale = "en",
): string {
  if (!label) return "";
  if (typeof label === "string") return label;
  const wanted = locale?.trim();
  if (wanted && label[wanted]) return label[wanted] as string;
  const base = wanted?.split("-")[0];
  if (base && label[base]) return label[base] as string;
  if (label[fallbackLocale]) return label[fallbackLocale] as string;
  // Deterministic, not insertion order: JSONB does not preserve it.
  for (const key of Object.keys(label).sort()) {
    const value = label[key];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return "";
}

/** The default-locale label, for messages, exports and generated specs. */
export function labelOf(field: { label: LocalizedText }): string {
  return resolveFieldLabel(field.label, undefined);
}
