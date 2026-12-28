import fs from "node:fs";
import path from "node:path";
import { ACTION_PERMISSIONS, PERMISSIONS } from "@noname/auth";
import { adminActionSchemas, adminComponentSchemas, validateCatalogElement } from "@noname/catalog";
import { featureFlagsAdminLabels } from "@noname/layout-defaults";
import { adminFlagsSpec } from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { flagActions } from "../../../core/actions/flags";

const FLAGS_DIR = path.join(process.cwd(), "packages/client/src/admin/components/flags");

/** `flags-labels.ts` is only the TypeScript mirror of the bundle, so it cannot prove label usage. */
const SOURCE_FILES = [
  "FeatureFlagsAdmin.tsx",
  "FlagDetail.tsx",
  "FlagDetailFields.tsx",
  "FlagArchiveDialog.tsx",
  "flag-display.ts",
  "flags-model.ts",
] as const;

const SPEC_ELEMENT = (() => {
  const spec = adminFlagsSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  return Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "FeatureFlagsAdmin",
  );
})();

describe("feature flags label / schema / spec / action parity", () => {
  it("keeps the flat label bundle, catalog schema, and seed spec in exact parity", () => {
    const expectedKeys = ["title", "description", ...Object.keys(featureFlagsAdminLabels)].sort();
    const schema = adminComponentSchemas.FeatureFlagsAdmin as unknown as {
      props: { shape: Record<string, unknown> };
    };

    expect(Object.keys(schema.props.shape).sort()).toEqual(expectedKeys);
    expect(SPEC_ELEMENT).toBeDefined();
    expect(Object.keys(SPEC_ELEMENT?.props ?? {}).sort()).toEqual(expectedKeys);
    expect(SPEC_ELEMENT?.props).toMatchObject({
      title: "Feature flags",
      ...featureFlagsAdminLabels,
    });
    expect(SPEC_ELEMENT?.props?.description).toEqual(expect.any(String));
    expect(
      validateCatalogElement({
        type: "FeatureFlagsAdmin",
        props: SPEC_ELEMENT?.props,
      }),
    ).toEqual({ ok: true });
  });

  it("references every flat label from the shipped component code and never fetches there", () => {
    const source = SOURCE_FILES.map((file) =>
      fs.readFileSync(path.join(FLAGS_DIR, file), "utf8"),
    ).join("\n");

    expect(source).not.toMatch(/fetch\s*\(/);
    const unreferenced = Object.keys(featureFlagsAdminLabels).filter(
      (key) => !new RegExp(`\\b${key}\\b`).test(source),
    );
    expect(unreferenced).toEqual([]);
    expect(source).not.toMatch(/\bforbiddenLabel\b/);
  });

  it("declares every flag action and gates only the mutating writes with flags:write", () => {
    const declared = new Set(Object.keys(adminActionSchemas));
    const missing = Object.keys(flagActions).filter((name) => !declared.has(name));

    expect(missing).toEqual([]);
    expect(adminActionSchemas).not.toHaveProperty("toggleBooleanFlag");
    expect(flagActions).not.toHaveProperty("toggleBooleanFlag");
    expect(ACTION_PERMISSIONS).not.toHaveProperty("toggleBooleanFlag");
    expect(ACTION_PERMISSIONS.updateFlag).toEqual({ all: [PERMISSIONS.FLAGS_WRITE] });
    expect(ACTION_PERMISSIONS.archiveFlag).toEqual({ all: [PERMISSIONS.FLAGS_WRITE] });
    for (const readAction of [
      "loadFlagDetail",
      "loadFlagHistory",
      "nextFlagHistoryPage",
      "previousFlagHistoryPage",
      "evaluateFlag",
      "clearFlagDetail",
    ]) {
      expect(ACTION_PERMISSIONS, readAction).not.toHaveProperty(readAction);
    }
  });
});
