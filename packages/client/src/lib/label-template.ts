/**
 * Fill `{name}` placeholders in a layout-owned sentence in one pass. Inserted values are data, not a
 * template: keeping the replacement single-pass stops a value from being re-scanned for another
 * placeholder (or from being interpreted as `$&`-style replacement syntax by `String.replace`).
 */
export function fillLabelTemplate(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}
