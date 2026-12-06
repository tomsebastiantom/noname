import { describe, expect, it } from "vitest";
import {
  BULK_SUBMISSION_MAX,
  FORM_PASSWORD_MAX_LENGTH,
  FORM_PASSWORD_MIN_LENGTH,
  type FormDefinitionDto,
  formDefinitionSchema,
  formDistributionSchema,
  formFieldSchema,
  formPasswordUnlockInputSchema,
  formPasswordUnlockResultSchema,
  formSettingsPatchInputSchema,
  formSettingsPatchSchema,
  formSettingsSchema,
  formSubmissionBulkInputSchema,
  formSubmissionBulkResultSchema,
  formSubmissionPageSchema,
  formSubmissionRowSchema,
  formsPath,
  formsRouteTable,
  normalizeSubmissionTag,
  renderFormResultSchema,
  SUBMISSION_TAG_MAX_LENGTH,
  SUBMISSION_TAGS_MAX,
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

describe("the settings patch (§5.3, §6)", () => {
  it("accepts every setting key as a patch, so a later setting cannot be silently un-settable", () => {
    const settingsShape = formSettingsSchema.shape as Record<string, unknown>;
    const patchShape = formSettingsPatchSchema.shape as Record<string, unknown>;
    for (const key of Object.keys(settingsShape)) {
      // `passwordProtected` is a read projection, not a setting; everything else must be mergeable.
      if (key === "passwordProtected") continue;
      expect(patchShape).toHaveProperty(key);
    }
    // …and the gate's write-only key exists only here.
    expect(patchShape).toHaveProperty("password");
    expect(settingsShape).not.toHaveProperty("password");
  });

  it("merges one key at a time and takes a null as a removal (RFC 7396)", () => {
    const one = formSettingsPatchSchema.parse({ retentionDays: 30 });
    expect(one).toEqual({ retentionDays: 30 });
    // A null is how JSON Merge Patch deletes a key: it is a value, not a mistake.
    expect(formSettingsPatchSchema.parse({ closedMessage: null })).toEqual({ closedMessage: null });
    // An unknown key is refused rather than stripped: a typo that "saved" nothing is worse than a 400.
    expect(formSettingsPatchSchema.safeParse({ retentionDay: 30 }).success).toBe(false);
    // The projection is not writable.
    expect(formSettingsPatchSchema.safeParse({ passwordProtected: true }).success).toBe(false);
  });

  it("bounds the password it accepts, and takes null to remove the gate", () => {
    expect(formSettingsPatchSchema.safeParse({ password: "open sesame" }).success).toBe(true);
    expect(formSettingsPatchSchema.safeParse({ password: null }).success).toBe(true);
    expect(
      formSettingsPatchSchema.safeParse({ password: "x".repeat(FORM_PASSWORD_MIN_LENGTH - 1) })
        .success,
    ).toBe(false);
    expect(
      formSettingsPatchSchema.safeParse({ password: "x".repeat(FORM_PASSWORD_MAX_LENGTH + 1) })
        .success,
    ).toBe(false);
  });

  it("carries `baseHash` beside the patch, in the same body", () => {
    const body = formSettingsPatchInputSchema.parse({
      retentionDays: null,
      baseHash: "a".repeat(64),
    });
    expect(body.baseHash).toBe("a".repeat(64));
    expect(formSettingsPatchInputSchema.safeParse({ baseHash: "not-a-digest" }).success).toBe(
      false,
    );
  });
});

describe("submission labels (§6)", () => {
  it("requires at least one tag on tag/untag, and refuses tags on the lifecycle actions", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(formSubmissionBulkInputSchema.safeParse({ action: "tag", ids: [id] }).success).toBe(
      false,
    );
    expect(
      formSubmissionBulkInputSchema.safeParse({ action: "tag", ids: [id], tags: ["vip"] }).success,
    ).toBe(true);
    expect(
      formSubmissionBulkInputSchema.safeParse({ action: "untag", ids: [id], tags: ["vip"] })
        .success,
    ).toBe(true);
    // A tag on a delete is the shape that deletes rows while the operator believes they are labelling them.
    expect(
      formSubmissionBulkInputSchema.safeParse({ action: "delete", ids: [id], tags: ["vip"] })
        .success,
    ).toBe(false);
    expect(
      formSubmissionBulkInputSchema.safeParse({ action: "spam", ids: [id], tags: ["vip"] }).success,
    ).toBe(false);
  });

  it("bounds a tag's length and charset, and how many one call may apply", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const withTags = (tags: string[]) =>
      formSubmissionBulkInputSchema.safeParse({ action: "tag", ids: [id], tags }).success;
    expect(withTags(["vip"])).toBe(true);
    expect(withTags(["q4-2026", "follow-up", "vip.customer"])).toBe(true);
    // Not a canonical tag: the server normalizes what the operator types, but the wire carries canonical labels.
    expect(withTags(["VIP"])).toBe(false);
    expect(withTags(["q4/2026"])).toBe(false);
    expect(withTags(["-leading-hyphen"])).toBe(false);
    expect(withTags(["x".repeat(SUBMISSION_TAG_MAX_LENGTH + 1)])).toBe(false);
    expect(
      withTags(Array.from({ length: SUBMISSION_TAGS_MAX + 1 }, (_, index) => `t${index}`)),
    ).toBe(false);
  });

  it("normalises an operator's tag to one canonical label", () => {
    expect(normalizeSubmissionTag("  VIP  ")).toBe("vip");
    expect(normalizeSubmissionTag("#follow up")).toBe("follow-up");
    expect(normalizeSubmissionTag("q4 2026")).toBe("q4-2026");
    // Impossible values are null, never a silent mangle into a different label.
    expect(normalizeSubmissionTag("q4/2026")).toBeNull();
    expect(normalizeSubmissionTag("   ")).toBeNull();
    expect(normalizeSubmissionTag("x".repeat(SUBMISSION_TAG_MAX_LENGTH + 1))).toBeNull();
  });

  it("refuses force on anything but a delete", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(
      formSubmissionBulkInputSchema.safeParse({ action: "delete", ids: [id], force: true }).success,
    ).toBe(true);
    expect(
      formSubmissionBulkInputSchema.safeParse({ action: "archive", ids: [id], force: true })
        .success,
    ).toBe(false);
    expect(
      formSubmissionBulkInputSchema.safeParse({
        action: "tag",
        ids: [id],
        tags: ["vip"],
        force: true,
      }).success,
    ).toBe(false);
  });

  it("requires the row's tags on the wire (an untagged row is `[]`)", () => {
    const row = {
      id: "s1",
      formId: "f1",
      formVersion: 1,
      status: "submitted",
      createdAt: "2026-12-06T10:00:00.000Z",
      data: {},
      consentVersion: null,
      clientKey: null,
      tags: [],
    };
    expect(formSubmissionRowSchema.safeParse(row).success).toBe(true);
    expect(formSubmissionRowSchema.safeParse({ ...row, tags: ["vip"] }).success).toBe(true);
    expect(formSubmissionRowSchema.safeParse({ ...row, tags: undefined }).success).toBe(false);
    expect(formSubmissionRowSchema.safeParse({ ...row, tags: ["VIP"] }).success).toBe(false);
  });
});

describe("the password gate's wire shapes (§5.3)", () => {
  it("answers a gate page as a closed result with its own reason", () => {
    const gated = { closed: true, message: "This form is password-protected.", reason: "password" };
    expect(renderFormResultSchema.safeParse(gated).success).toBe(true);
    // The reason is what tells the client to render a password form rather than a sentence.
    expect(renderFormResultSchema.safeParse({ ...gated, reason: "locked" }).success).toBe(false);
  });

  it("takes an optional password and answers the token that opens the form", () => {
    expect(formPasswordUnlockInputSchema.safeParse({}).success).toBe(true);
    expect(formPasswordUnlockInputSchema.safeParse({ password: "open sesame" }).success).toBe(true);
    expect(
      formPasswordUnlockInputSchema.safeParse({
        password: "x".repeat(FORM_PASSWORD_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      formPasswordUnlockResultSchema.safeParse({
        unlocked: true,
        accessToken: "payload.signature",
        expiresAt: "2026-12-06T10:30:00.000Z",
      }).success,
    ).toBe(true);
    // The result is never a bare `true`: the client needs the token to call the capability.
    expect(formPasswordUnlockResultSchema.safeParse({ unlocked: true }).success).toBe(false);
  });

  it("declares the two new routes in the table, so the client spells no path of its own", () => {
    expect(formsRouteTable.patchSettings).toMatchObject({ method: "PATCH" });
    expect(formsRouteTable.patchSettings.path).toBe("/api/forms/:formId/settings");
    expect(formsRouteTable.unlockPassword).toMatchObject({ method: "POST" });
    expect(formsRouteTable.unlockPassword.path).toBe("/api/forms/public/:slug/password");
    expect(formsPath(formsRouteTable.unlockPassword, { slug: "spring intake" })).toBe(
      "/api/forms/public/spring%20intake/password",
    );
  });
});
