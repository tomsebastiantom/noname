import { coerceScalarString } from "@noname/shared";
import type { ContentTypeSchema } from "./schema";

export const DEFAULT_CONTENT_LOCALE = "en-US";

/** Resolve a field value from a locale map: exact locale -> tenant default -> base language -> sorted-first. */
export function pickLocalizedValue(value: unknown, locale: string, defaultLocale: string): unknown {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const map = value as Record<string, unknown>;
    if (locale in map) return map[locale];
    if (defaultLocale in map) return map[defaultLocale];
    // The locale's base language (en-GB -> en) beats an arbitrary locale.
    const base = locale.split("-")[0];
    if (base && base !== locale && base in map) return map[base];
    // Deterministic last resort: insertion order is not preserved by JSONB, so two reads of the same row
    // could return different translations. Sorted keys always answer the same way.
    const first = Object.keys(map).sort()[0];
    return first === undefined ? undefined : map[first];
  }
  return value;
}

/** Display label for a content row — title field, else first text field, else document key. */
export function labelFromContentData(
  schema: ContentTypeSchema | null,
  data: Record<string, unknown>,
  key: string,
  locale: string,
  defaultLocale: string = DEFAULT_CONTENT_LOCALE,
): string {
  const titleField =
    schema?.fields.find((f) => f.key === "title") ??
    schema?.fields.find((f) => f.type === "text" || f.type === "longText");
  if (titleField) {
    const raw = data[titleField.key];
    const picked = titleField.isLocalizable ? pickLocalizedValue(raw, locale, defaultLocale) : raw;
    const label = coerceScalarString(picked).trim();
    if (label !== "") return label;
  }
  return key;
}

/** Convenience for admin list rows ({ id, key, data }). */
export function entryLabel(
  entry: { key: string; data: Record<string, unknown> },
  schema: ContentTypeSchema,
  locale: string,
  defaultLocale: string = DEFAULT_CONTENT_LOCALE,
): string {
  return labelFromContentData(schema, entry.data, entry.key, locale, defaultLocale);
}
