import { describe, expect, it } from "vitest";
import { schemaDigest, schemaDrifted } from "./schema-digest";

const schema = {
  fields: [
    { key: "title", type: "text", required: true, isLocalizable: true, label: "Title" },
    { key: "slug", type: "text", required: true, isLocalizable: false, label: "Slug" },
  ],
};

describe("schemaDigest", () => {
  it("is stable across key order", () => {
    const reordered = {
      fields: [
        { label: "Title", isLocalizable: true, required: true, type: "text", key: "title" },
        { label: "Slug", isLocalizable: false, required: true, type: "text", key: "slug" },
      ],
    };

    expect(schemaDigest(schema)).toBe(schemaDigest(reordered));
  });

  it("changes when a field changes", () => {
    const changed = {
      fields: [{ ...schema.fields[0]!, required: false }, schema.fields[1]!],
    };

    expect(schemaDrifted(schema, changed)).toBe(true);
  });

  it("keeps array order meaningful", () => {
    expect(
      schemaDrifted(
        { fields: [schema.fields[0], schema.fields[1]] },
        { fields: [schema.fields[1], schema.fields[0]] },
      ),
    ).toBe(true);
  });

  it("reports no drift for identical schemas", () => {
    expect(schemaDrifted(schema, structuredClone(schema))).toBe(false);
  });
});
