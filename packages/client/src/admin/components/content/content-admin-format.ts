/** Presentation helpers shared by the Content list and editor. No product copy here. */

export function fillContentTemplate(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/** `notification_email` → `Notification email`; an already readable name is preserved. */
export function humanizeContentName(value: string): string {
  const words = value.split(/_+/).filter(Boolean);
  if (words.length === 0) return value;
  const first = words[0] as string;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...words.slice(1)].join(" ");
}

export function titleCaseStatus(status: string): string {
  if (!status) return status;
  return status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");
}

/** Friendly language/region name for a locale tab, falling back to the exact code. */
export function localeDisplayName(locale: string): string {
  try {
    const parsed = new Intl.Locale(locale);
    const languageNames = new Intl.DisplayNames(["en"], { type: "language" });
    const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
    const language = parsed.language ? languageNames.of(parsed.language) : undefined;
    const region = parsed.region ? regionNames.of(parsed.region) : undefined;
    if (language && region) return `${language} (${region})`;
    if (language) return language;
  } catch {
    // An unknown tag (or an engine without Intl.DisplayNames) still has its code.
  }
  return locale;
}

export function formatFullTimestamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

export function previewValue(value: string, maxLength = 80): string {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, Math.max(1, maxLength - 1))}…`;
}

export function joinFieldNames(fields: readonly string[], separator = ", "): string {
  return fields.join(separator);
}
