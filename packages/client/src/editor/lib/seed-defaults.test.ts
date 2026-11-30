import { catalogComponentSchemas } from "@noname/catalog";
import { describe, expect, it } from "vitest";
import { EDITOR_COMPONENT_OVERRIDES } from "./editor-overrides";

/**
 * CAT-06: defaults had three authors — the Zod schema, the editor's `seedConfig`, and the catalogue's own seed copy — so
 * `.default()` was documentation rather than behaviour, and the two default sets could drift undetectably.
 *
 * The invariant: **a default exists in the schema, or it does not exist.** A seed may only carry values a schema cannot
 * express (a demo image URL, a listing key). Duplicating a declared default is the defect, even when the values happen
 * to agree today — that is exactly the state that drifts.
 */
describe("editor seeds do not restate schema defaults", () => {
  it("seeds no key the schema already defaults", () => {
    const duplicates: string[] = [];

    for (const [type, override] of Object.entries(EDITOR_COMPONENT_OVERRIDES)) {
      const seed = override.seedConfig;
      if (!seed) continue;

      const schema = (catalogComponentSchemas as Record<string, { props?: unknown } | undefined>)[
        type
      ];
      if (!schema?.props) continue;

      const parsed = (
        schema.props as { safeParse: (value: unknown) => { success: boolean; data?: unknown } }
      ).safeParse({});
      if (!parsed.success) continue;
      const defaults = parsed.data as Record<string, unknown>;

      for (const key of Object.keys(seed)) {
        if (key in defaults) duplicates.push(`${type}.${key}`);
      }
    }

    expect(duplicates).toEqual([]);
  });
});
