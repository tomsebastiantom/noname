import { describe, expect, it } from "vitest";
import {
  BULK_SUBMISSION_MAX,
  type FormDefinitionDto,
  formDefinitionSchema,
  formDistributionSchema,
  formFieldSchema,
  formSettingsSchema,
  formSubmissionBulkInputSchema,
  formSubmissionBulkResultSchema,
  formSubmissionPageSchema,
  renderFormResultSchema,
  submitFormResultSchema,
} from "./forms";

/**
 * The forms wire shapes (CON-01), including the logic half of RFC-FORM-002.
 *
 * These are not the grammar — the server's `validateFormLogic` is — but a client must never read a definition it
 * cannot type, and a definition the schema silently strips is a logic section that vanishes on the next save.
 */

const definition: FormDefinitionDto = {
  title: "Spring intake",
  fields: [
    { key: "name", type: "text", label: "Name", required: true },
    {
      key: "topic",
      type: "select",
      label: "Topic",
      options: [
        { value: "studio", label: "Studio" },
        { value: "tuition", label: "Tuition" },
      ],
    },
    {
      key: "amount",
      type: "number",
      label: "Amount",
      visibleIf: {
        all: [
          { field: "topic", operator: "equals", value: "tuition" },
          {
            any: [
              { field: "name", operator: "exists" },
              { field: "name", operator: "notEquals", value: "" },
            ],
          },
        ],
      },
      requiredIf: { all: [{ field: "topic", operator: "in", value: ["tuition"] }] },
    },
  ],
  settings: { hiddenFieldPolicy: "reject" },
  computed: [
    {
      key: "deposit",
      label: "Deposit",
      expression: { mul: [{ field: "amount" }, 0.25] },
      format: { type: "money", currencyField: "currency" },
      showToRespondent: true,
    },
    {
      key: "score",
      label: "Score",
      expression: {
        if: [
          { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
          { round: [{ sum: [{ const: 2 }, 1] }, 0] },
          { avg: [{ field: "amount" }, { const: 0 }] },
        ],
      },
    },
  ],
  steps: [
    { key: "about", title: "About", fields: ["name"] },
    {
      key: "money",
      title: "Money",
      fields: ["topic", "amount"],
      visibleIf: { all: [{ field: "name", operator: "exists" }] },
    },
  ],
  endings: [
    {
      key: "tuition-track",
      title: "Your tuition estimate",
      body: "Thanks ${/form/name}",
      visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
      redirectPath: "/tuition",
    },
    { key: "thanks", title: "Thank you", default: true },
  ],
  logicTests: [
    {
      name: "studio branch",
      data: { topic: "studio" },
      expect: { visible: ["name", "topic"], ending: "thanks", computed: {} },
    },
  ],
};

describe("the form definition wire shape", () => {
  it("carries the logic sections through instead of stripping them", () => {
    const parsed = formDefinitionSchema.parse(definition);
    expect(parsed.steps).toHaveLength(2);
    expect(parsed.endings).toHaveLength(2);
    expect(parsed.computed).toHaveLength(2);
    expect(parsed.logicTests).toHaveLength(1);
    expect(parsed.fields[2]?.visibleIf).toEqual(definition.fields[2]?.visibleIf);
    expect(parsed.settings?.hiddenFieldPolicy).toBe("reject");
  });

  it("keeps a nested condition and a nested expression intact", () => {
    const parsed = formDefinitionSchema.parse(definition);
    expect(parsed.computed?.[1]?.expression).toEqual(definition.computed?.[1]?.expression);
  });

  it("rejects an unknown condition operator", () => {
    const broken = {
      ...definition,
      fields: [
        {
          key: "a",
          type: "text",
          label: "A",
          visibleIf: { all: [{ field: "a", operator: "matches", value: "x" }] },
        },
      ],
    };
    expect(formDefinitionSchema.safeParse(broken).success).toBe(false);
  });

  it("rejects an unknown expression operator", () => {
    const broken = {
      ...definition,
      computed: [{ key: "x", label: "X", expression: { pow: [{ field: "amount" }, 2] } }],
    };
    expect(formDefinitionSchema.safeParse(broken).success).toBe(false);
  });

  it("keeps the field-level conditions on a single field", () => {
    const parsed = formFieldSchema.parse(definition.fields[2]);
    expect(parsed.visibleIf).toBeDefined();
    expect(parsed.requiredIf).toEqual({
      all: [{ field: "topic", operator: "in", value: ["tuition"] }],
    });
  });
});

describe("the anonymous capability responses", () => {
  it("accepts an open form and a submit result with the server's derivation", () => {
    expect(
      renderFormResultSchema.safeParse({
        closed: false,
        form: { formId: "f1", version: 3, definition },
        capture: {
          partial: { enabled: false, notice: null, retentionDays: 30 },
          captcha: null,
        },
      }).success,
    ).toBe(true);
    expect(
      submitFormResultSchema.safeParse({
        submissionId: "s1",
        status: "submitted",
        ending: "tuition-track",
        computed: { deposit: 600 },
      }).success,
    ).toBe(true);
  });

  it("accepts a closed form, with the reason §5.3 distinguishes", () => {
    expect(
      renderFormResultSchema.safeParse({
        closed: true,
        reason: "archived",
        message: "Closed",
      }).success,
    ).toBe(true);
    expect(
      renderFormResultSchema.safeParse({
        closed: true,
        reason: "closeAfter",
        message: null,
      }).success,
    ).toBe(true);
    // A closed result with no reason is the shape that made "archived" indistinguishable from "capped": refused.
    expect(renderFormResultSchema.safeParse({ closed: true, message: "Closed" }).success).toBe(
      false,
    );
  });

  it("rejects a submit result that lost the authoritative ending", () => {
    // A response missing `ending`/`computed` is a server that predates this contract: fail in the browser rather
    // than show a success screen with a client-side guess.
    expect(
      submitFormResultSchema.safeParse({ submissionId: "s1", status: "submitted" }).success,
    ).toBe(false);
  });
});

describe("the submissions ops surface (§6)", () => {
  it("bounds the retention window where the operator authors it", () => {
    expect(formSettingsSchema.parse({ retentionDays: 30 }).retentionDays).toBe(30);
    expect(formSettingsSchema.safeParse({ retentionDays: 0 }).success).toBe(false);
    expect(formSettingsSchema.safeParse({ retentionDays: 3651 }).success).toBe(false);
    expect(formSettingsSchema.safeParse({ retentionDays: 1.5 }).success).toBe(false);
  });

  it("carries the page's retention posture as its own shape", () => {
    const page = {
      items: [],
      nextBefore: null,
      counts: { total: 0, submitted: 0, partial: 0, spam: 0, awaiting_payment: 0, paid: 0 },
      retention: {
        rows: 4,
        archived: 1,
        oldestAt: "2026-01-01T00:00:00.000Z",
        nextPurgeAt: "2026-12-20T00:00:00.000Z",
        retentionDays: 90,
      },
      definitions: {},
    };
    expect(formSubmissionPageSchema.safeParse(page).success).toBe(true);
    // The panel renders these numbers together; a page without them would show zeroes that look like data.
    expect(formSubmissionPageSchema.safeParse({ ...page, retention: undefined }).success).toBe(
      false,
    );
    expect(
      formSubmissionPageSchema.safeParse({
        ...page,
        retention: { ...page.retention, retentionDays: -1 },
      }).success,
    ).toBe(false);
  });

  it("names three bulk actions and refuses a fourth or an unbounded batch", () => {
    expect(
      formSubmissionBulkInputSchema.safeParse({
        action: "spam",
        ids: ["11111111-1111-4111-8111-111111111111"],
      }).success,
    ).toBe(true);
    expect(
      formSubmissionBulkInputSchema.safeParse({
        action: "purge",
        ids: ["11111111-1111-4111-8111-111111111111"],
      }).success,
    ).toBe(false);
    expect(
      formSubmissionBulkInputSchema.safeParse({
        action: "delete",
        ids: Array.from(
          { length: BULK_SUBMISSION_MAX + 1 },
          (_, index) => `1111111${index}-1111-4111-8111-111111111111`,
        ),
      }).success,
    ).toBe(false);
  });

  it("requires a per-id reason on a skipped row", () => {
    const valid = {
      action: "spam",
      requested: 2,
      changed: ["a"],
      skipped: [{ id: "b", reason: "a paid submission is not spam" }],
      audited: 1,
    };
    expect(formSubmissionBulkResultSchema.safeParse(valid).success).toBe(true);
    expect(
      formSubmissionBulkResultSchema.safeParse({
        ...valid,
        skipped: [{ id: "b" }],
      }).success,
    ).toBe(false);
  });

  it("ships the RFC's embed script snippet alongside the iframe and popup ones", () => {
    const distribution = {
      formId: "f1",
      slug: "spring-intake",
      revision: 1,
      canonical: { url: "https://x.example/f/spring-intake", path: "/f/spring-intake" },
      embed: { url: "https://x.example/f/spring-intake?mode=embed", path: "/f/s?mode=embed" },
      popup: { url: "https://x.example/f/spring-intake?mode=popup", path: "/f/s?mode=popup" },
      iframeSnippet: "<iframe></iframe>",
      popupSnippet: "<button></button>",
      embedScript: '<script src="https://x.example/embed.js" data-form="spring-intake"></script>',
      qr: {
        canonical: "https://x.example/qr?target=canonical",
        embed: "https://x.example/qr?target=embed",
        popup: "https://x.example/qr?target=popup",
      },
    };
    expect(formDistributionSchema.safeParse(distribution).success).toBe(true);
    expect(
      formDistributionSchema.safeParse({ ...distribution, embedScript: undefined }).success,
    ).toBe(false);
  });
});
