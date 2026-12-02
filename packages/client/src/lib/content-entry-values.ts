import type { ContentTypeSchema } from "../admin/content-entries";

/**
 * Field types a content entry actually edits. Everything else (relations, computed fields) is server-owned and must not appear in a create form.
 *
 * It lives here with \`emptyValuesForSchema\` because both the action that seeds a form and the admin component that renders it need the same answer, and
 * two copies are how the two drifted apart before.
 */
export function isEditableField(type: string): boolean {
  return type !== "relation" && type !== "computed";
}

/** The initial (empty) value for every editable field of a schema. */
export function emptyValuesForSchema(typeSchema: ContentTypeSchema): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of typeSchema.fields) {
    if (!isEditableField(field.type)) continue;
    out[field.key] = field.type === "boolean" ? "false" : "";
  }
  return out;
}
