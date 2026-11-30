import { describe, expect, it } from "vitest";
import {
  FIELD_BEHAVIOUR,
  fieldEditorFor,
  isEditableFieldType,
  isSearchableFieldType,
} from "./field-types";
import type { FieldType } from "./schema";

const ALL_FIELD_TYPES: FieldType[] = [
  "text",
  "longText",
  "richText",
  "number",
  "boolean",
  "date",
  "media",
  "mediaList",
  "reference",
  "array",
  "json",
  "enum",
];

describe("field-type registry", () => {
  it("has a behaviour for every declared field type", () => {
    // `satisfies Record<FieldType, FieldBehaviour>` makes this a compile error; the runtime list keeps the
    // test honest if the union grows without this file being updated.
    expect(Object.keys(FIELD_BEHAVIOUR).sort()).toEqual([...ALL_FIELD_TYPES].sort());
  });

  it("makes every field type authorable", () => {
    // The client's hand-written list omitted enum/array/mediaList, so those inputs were silently absent.
    for (const type of ALL_FIELD_TYPES) {
      expect(isEditableFieldType(type), type).toBe(true);
      expect(fieldEditorFor(type), type).toEqual(FIELD_BEHAVIOUR[type].editor);
    }
  });

  it("gives the enum an editor and the lists a JSON editor", () => {
    expect(fieldEditorFor("enum")).toBe("select");
    expect(fieldEditorFor("array")).toBe("json");
    expect(fieldEditorFor("mediaList")).toBe("json");
    expect(fieldEditorFor("date")).toBe("date");
  });

  it("keeps the searchable set to the text-ish types", () => {
    expect(isSearchableFieldType("text")).toBe(true);
    expect(isSearchableFieldType("richText")).toBe(true);
    expect(isSearchableFieldType("enum")).toBe(false);
    expect(isSearchableFieldType("number")).toBe(false);
  });

  it("rejects an unknown type", () => {
    expect(isEditableFieldType("string")).toBe(false);
    expect(fieldEditorFor("string")).toBeNull();
  });
});
