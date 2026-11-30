import type { FieldType } from "./schema";

/**
 * Field-type behaviour registry.
 *
 * `FieldType` was a bare union re-enumerated by every consumer: the validator's `switch`, and — incompletely —
 * the client's `isEditableField`, which silently omitted `enum`, `array` and `mediaList`, so a required enum field
 * could not be authored at all. A bare union has no exhaustiveness gate, so each list quietly went stale.
 *
 * One table, `satisfies Record<FieldType, FieldBehaviour>`: adding a union member is a compile error until it has
 * a behaviour, and consumers derive from the table instead of re-listing members.
 */
export type FieldEditor =
  | "text"
  | "longText"
  | "richText"
  | "number"
  | "boolean"
  | "date"
  | "media"
  | "reference"
  | "select"
  | "json";

export interface FieldBehaviour {
  /** Which input the admin UI renders for this type. */
  editor: FieldEditor;
  /** Whether the server indexes the value for search. */
  searchable: boolean;
}

export const FIELD_BEHAVIOUR = {
  text: { editor: "text", searchable: true },
  longText: { editor: "longText", searchable: true },
  richText: { editor: "richText", searchable: true },
  number: { editor: "number", searchable: false },
  boolean: { editor: "boolean", searchable: false },
  date: { editor: "date", searchable: false },
  media: { editor: "media", searchable: false },
  mediaList: { editor: "json", searchable: false },
  reference: { editor: "reference", searchable: false },
  array: { editor: "json", searchable: false },
  json: { editor: "json", searchable: false },
  enum: { editor: "select", searchable: false },
} as const satisfies Record<FieldType, FieldBehaviour>;

/** Every field type has an editor, so every field type is authorable. */
export function isEditableFieldType(type: string): type is FieldType {
  return Object.hasOwn(FIELD_BEHAVIOUR, type);
}

export function fieldEditorFor(type: string): FieldEditor | null {
  return isEditableFieldType(type) ? FIELD_BEHAVIOUR[type].editor : null;
}

export function isSearchableFieldType(type: string): boolean {
  return isEditableFieldType(type) && FIELD_BEHAVIOUR[type].searchable;
}
