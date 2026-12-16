import {
  buildContentSearchText,
  labelFromContentData,
  normalizeSearchText,
} from "@noname/documents";
import type { ContentTypeSchema } from "../../../kernel/documents/ports";

/**
 * The one derivation used to maintain the admin Content entries projection (L10).
 *
 * The label goes through the existing schema/locale helper (`title` field, else the first text
 * field, else the document key). The search blob adds that derived label (so the fallback key is
 * searchable too) to the existing schema-derived searchable text. `buildContentSearchText` reads
 * the editable draft, including every localization of a localizable field, so no publication
 * slice can hide or leak into admin search; the admin endpoint is tenant-authorised.
 */
export function contentAdminProjectionText(
  schema: ContentTypeSchema,
  data: Record<string, unknown>,
  key: string,
  locale: string,
  defaultLocale: string,
): { label: string; searchText: string } {
  const label = labelFromContentData(schema, data, key, locale, defaultLocale);
  const searchText = normalizeSearchText(`${label} ${buildContentSearchText(schema, data)}`);
  return { label, searchText };
}
