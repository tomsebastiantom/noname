import { describe, expect, it } from "vitest";
import {
  type ContentLocalePublication,
  type ContentPublication,
  buildPublishPlan,
  editorValuesForLocale,
  localizableFallbackHints,
  publishLocalesForScope,
  remainingDraftLocales,
  valuesEqual,
} from "./content-entry-editor-state";

const schema = {
  fields: [
    {
      key: "title",
      type: "text" as const,
      required: true,
      isLocalizable: true,
      label: "Title",
    },
    {
      key: "price",
      type: "number" as const,
      required: false,
      isLocalizable: false,
      label: "Price",
    },
  ],
};

const entry = {
  data: {
    title: { "en-US": "Hello", "fr-FR": "Bonjour" },
    price: 10,
  },
};

function locale(
  overrides: Partial<ContentLocalePublication> & { locale: string },
): ContentLocalePublication {
  return {
    enabled: true,
    state: "published",
    published: true,
    hasDraftChanges: false,
    canPublish: true,
    changedFields: [],
    missingRequiredFields: [],
    errors: [],
    publishedAt: "2026-12-16T10:00:00.000Z",
    publishedRevision: 1,
    ...overrides,
  };
}

function publication(
  locales: ContentLocalePublication[],
  shared: Partial<ContentPublication["shared"]> = {},
): ContentPublication {
  return {
    defaultLocale: "en-US",
    revision: 2,
    locales,
    shared: {
      published: true,
      hasDraftChanges: false,
      changedFields: [],
      missingRequiredFields: [],
      errors: [],
      publishedAt: "2026-12-16T10:00:00.000Z",
      publishedRevision: 1,
      ...shared,
    },
  };
}

describe("content editor values and dirty guard helpers", () => {
  it("loads only the active locale's localizable draft plus shared fields", () => {
    expect(editorValuesForLocale(entry, schema, "fr-FR")).toEqual({
      title: "Bonjour",
      price: "10",
    });
    // de-DE has no title: never copy the English fallback into the values that save would write.
    expect(editorValuesForLocale(entry, schema, "de-DE")).toEqual({
      title: "",
      price: "10",
    });
  });

  it("offers fallback hints for missing active-locale values without using them as values", () => {
    expect(localizableFallbackHints(entry, schema, "de-DE", "en-US")).toEqual({
      title: { fallbackLocale: "en-US", preview: "Hello" },
    });
    expect(localizableFallbackHints(entry, schema, "fr-FR", "en-US")).toEqual({});
    expect(localizableFallbackHints(entry, schema, "en-US", "en-US")).toEqual({});
  });

  it("resets dirty tracking when values return to the saved baseline", () => {
    const baseline = editorValuesForLocale(entry, schema, "fr-FR");
    expect(valuesEqual(baseline, { ...baseline })).toBe(true);
    expect(valuesEqual(baseline, { ...baseline, title: "Salut" })).toBe(false);
    expect(valuesEqual(baseline, { ...baseline, title: "Bonjour" })).toBe(true);
  });
});

describe("publish scope planning", () => {
  const en = locale({ locale: "en-US" });
  const fr = locale({
    locale: "fr-FR",
    state: "draft_changes",
    hasDraftChanges: true,
    changedFields: ["title"],
  });
  const de = locale({
    locale: "de-DE",
    state: "invalid",
    published: true,
    hasDraftChanges: true,
    canPublish: false,
    changedFields: ["title"],
    missingRequiredFields: ["title"],
  });

  it("defaults to the current changed locale and only selects changed, valid locales", () => {
    const plan = buildPublishPlan(publication([en, fr, de]), "fr-FR");
    expect(plan.defaultScope).toBe("current");
    expect(plan.defaultSelected).toEqual(["fr-FR"]);
    expect(plan.currentEligible).toBe(true);
    expect(plan.allEligible).toBe(false);
    expect(plan.nothingToPublish).toBe(false);
    expect(plan.rows.map((row) => [row.locale, row.selectable])).toEqual([
      ["en-US", false],
      ["fr-FR", true],
      ["de-DE", false],
    ]);
    expect(publishLocalesForScope(plan, "current", new Set())).toEqual(["fr-FR"]);
    expect(publishLocalesForScope(plan, "selected", new Set(["fr-FR", "de-DE"]))).toEqual([
      "fr-FR",
    ]);
    expect(publishLocalesForScope(plan, "all", new Set())).toBeNull();
  });

  it("unlocks valid enabled rows as shared-change carriers when shared fields are pending", () => {
    const plan = buildPublishPlan(
      publication([en, fr], { hasDraftChanges: true, changedFields: ["price"] }),
      "en-US",
    );
    expect(plan.sharedHasDraftChanges).toBe(true);
    expect(plan.sharedChangedFields).toEqual(["price"]);
    expect(plan.sharedBlocksPublish).toBe(false);
    expect(plan.nothingToPublish).toBe(false);
    expect(plan.rows.every((row) => row.selectable)).toBe(true);
    expect(plan.rows.map((row) => [row.locale, row.sharedCarrier])).toEqual([
      ["en-US", true],
      ["fr-FR", false],
    ]);
    expect(plan.defaultScope).toBe("current");
    expect(plan.currentEligible).toBe(true);
    expect(plan.allEligible).toBe(true);
    expect(publishLocalesForScope(plan, "current", new Set())).toEqual(["en-US"]);
    expect(publishLocalesForScope(plan, "selected", new Set(["fr-FR"]))).toEqual(["fr-FR"]);
    expect(publishLocalesForScope(plan, "selected", new Set())).toBeNull();
    expect(publishLocalesForScope(plan, "all", new Set())).toBe("all");
  });

  it("blocks every scope when shared required fields are missing", () => {
    const plan = buildPublishPlan(
      publication([en, fr], {
        hasDraftChanges: true,
        missingRequiredFields: ["price"],
      }),
      "en-US",
    );
    expect(plan.sharedBlocksPublish).toBe(true);
    expect(plan.rows.some((row) => row.selectable)).toBe(false);
    expect(plan.currentEligible).toBe(false);
    expect(plan.allEligible).toBe(false);
    expect(publishLocalesForScope(plan, "current", new Set())).toBeNull();
    expect(publishLocalesForScope(plan, "selected", new Set(["en-US"]))).toBeNull();
    expect(publishLocalesForScope(plan, "all", new Set())).toBeNull();
  });

  it("offers no publish when neither shared nor locale drafts changed", () => {
    const frClean = locale({ locale: "fr-FR" });
    const plan = buildPublishPlan(publication([en, frClean]), "fr-FR");
    expect(plan.nothingToPublish).toBe(true);
    expect(plan.currentEligible).toBe(false);
    expect(plan.allEligible).toBe(false);
    expect(plan.defaultScope).toBe("selected");
    expect(plan.defaultSelected).toEqual([]);
    expect(publishLocalesForScope(plan, "current", new Set())).toBeNull();
    expect(publishLocalesForScope(plan, "selected", new Set(["en-US"]))).toBeNull();
    expect(publishLocalesForScope(plan, "all", new Set())).toBeNull();
  });

  it("reports remaining draft locales from the publish response publication", () => {
    expect(remainingDraftLocales(publication([en, fr, de]))).toEqual(["fr-FR", "de-DE"]);
    expect(
      remainingDraftLocales(
        publication([
          en,
          { ...de, enabled: false },
          { ...fr, hasDraftChanges: false },
        ]),
      ),
    ).toEqual([]);
    expect(remainingDraftLocales(undefined)).toEqual([]);
  });
});
