import { describe, expect, it } from "vitest";
import { resolveFieldLabel } from "./form-text";
import {
  consentAnswers,
  DEFAULT_ALLOWED_UPLOAD_MIMES,
  defaultFormPresentation,
  type FormDefinition,
  fieldChecks,
  identifyingAnswer,
  isFormPasswordSecret,
  MAX_FILE_BYTES,
  MAX_RETENTION_DAYS,
  PASSWORD_SECRET_BOUNDS,
  validateExportPresets,
  validateFormDefinition,
  validateFormSubmission,
  validatePublishableForm,
} from "./forms";

const baseForm: FormDefinition = {
  title: "Spring intake",
  fields: [
    { key: "name", type: "text", label: "Name", required: true, constraints: { minLength: 2 } },
    { key: "email", type: "email", label: "Email", required: true },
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
      key: "interests",
      type: "multiselect",
      label: "Interests",
      options: [
        { value: "clay", label: "Clay" },
        { value: "wheel", label: "Wheel" },
      ],
    },
    { key: "startDate", type: "date", label: "Start date" },
    { key: "score", type: "rating", label: "Score", constraints: { maxRating: 10 } },
    {
      key: "consent",
      type: "consent",
      label: "Email me",
      consent: { purpose: "marketing", version: "v1" },
    },
  ],
};

describe("validateFormDefinition", () => {
  it("accepts a well-formed form", () => {
    expect(validateFormDefinition(baseForm)).toEqual({ valid: true });
  });

  it("rejects a missing title and empty fields", () => {
    const result = validateFormDefinition({ title: " ", fields: [] });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((e) => e.code)).toEqual(expect.arrayContaining(["required", "empty"]));
  });

  it("rejects duplicate and malformed keys", () => {
    const result = validateFormDefinition({
      title: "x",
      fields: [
        { key: "Email", type: "email", label: "Email" },
        { key: "a", type: "text", label: "A" },
        { key: "a", type: "text", label: "A again" },
      ],
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(["invalid_key", "duplicate_key"]),
    );
  });

  it("rejects unknown field types", () => {
    const result = validateFormDefinition({
      title: "x",
      fields: [{ key: "v", type: "video", label: "Video" }],
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.code).toBe("invalid_type");
  });

  it("requires options for select fields", () => {
    const result = validateFormDefinition({
      title: "x",
      fields: [{ key: "topic", type: "select", label: "Topic" }],
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.code).toBe("options_required");
  });

  it("requires a consent text version", () => {
    const result = validateFormDefinition({
      title: "x",
      fields: [{ key: "c", type: "consent", label: "Consent" }],
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.code).toBe("consent_version_required");
  });

  it("rejects an invalid pattern", () => {
    const result = validateFormDefinition({
      title: "x",
      fields: [{ key: "a", type: "text", label: "A", constraints: { pattern: "([a-z" } }],
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.code).toBe("invalid_constraints");
  });
});

describe("validatePublishableForm", () => {
  it("requires an identifying field", () => {
    const result = validatePublishableForm({
      title: "Contact",
      fields: [{ key: "note", type: "longText", label: "Note" }],
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.code).toBe("identifying_field_required");
  });

  it("requires consent for a marketing form", () => {
    const result = validatePublishableForm({
      title: "Newsletter",
      fields: [{ key: "email", type: "email", label: "Email" }],
      settings: { marketing: true },
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.code).toBe("consent_required");
  });

  it("passes with email and consent for a marketing form", () => {
    expect(validatePublishableForm({ ...baseForm, settings: { marketing: true } })).toEqual({
      valid: true,
    });
  });
});

describe("validateFormSubmission", () => {
  it("accepts a complete submission and normalises strings", () => {
    const result = validateFormSubmission(baseForm, {
      name: "  Ada  ",
      email: "ada@example.com",
      topic: "studio",
      interests: ["clay", "wheel", "clay"],
      startDate: "2026-12-01",
      score: 8,
      consent: { granted: true, version: "v1", at: "2026-11-24T12:00:00.000Z" },
    });
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.data.name).toBe("Ada");
    expect(result.data.interests).toEqual(["clay", "wheel"]);
  });

  it("rejects unknown keys", () => {
    const result = validateFormSubmission(baseForm, { email: "a@b.co", isAdmin: true });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors).toContainEqual(
      expect.objectContaining({ field: "isAdmin", code: "unknown_field" }),
    );
  });

  it("enforces required fields and treats blank strings as absent", () => {
    const result = validateFormSubmission(baseForm, { name: "   ", email: "" });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((e) => e.field)).toEqual(expect.arrayContaining(["name", "email"]));
  });

  it("validates email, url, phone, date and options", () => {
    const form: FormDefinition = {
      title: "x",
      fields: [
        { key: "email", type: "email", label: "Email" },
        { key: "site", type: "url", label: "Site" },
        { key: "phone", type: "phone", label: "Phone" },
        { key: "when", type: "date", label: "When" },
        {
          key: "topic",
          type: "select",
          label: "Topic",
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ],
        },
      ],
    };
    const result = validateFormSubmission(form, {
      email: "not-an-email",
      site: "ftp://example.com",
      phone: "12",
      when: "not-a-date",
      topic: "c",
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining([
        "invalid_email",
        "invalid_url",
        "invalid_phone",
        "invalid_date",
        "invalid_option",
      ]),
    );
  });

  it("enforces numeric ranges", () => {
    const form: FormDefinition = {
      title: "x",
      fields: [{ key: "n", type: "number", label: "N", constraints: { min: 1, max: 5 } }],
    };
    const result = validateFormSubmission(form, { n: 9 });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.code).toBe("out_of_range");
  });

  it("rejects a multiselect value that is not an option", () => {
    const result = validateFormSubmission(baseForm, {
      email: "ada@example.com",
      interests: ["clay", "gold"],
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors).toContainEqual(
      expect.objectContaining({ field: "interests", code: "invalid_option" }),
    );
  });

  it("requires consent granted against the declared text version", () => {
    const consentForm: FormDefinition = {
      title: "Newsletter",
      fields: [
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "consent",
          type: "consent",
          label: "Email me",
          consent: { purpose: "marketing", version: "v1" },
        },
      ],
    };
    const notGranted = validateFormSubmission(consentForm, { email: "a@b.co" });
    expect(notGranted.valid).toBe(false);
    if (notGranted.valid) return;
    expect(notGranted.errors).toContainEqual(
      expect.objectContaining({ field: "consent", code: "required" }),
    );

    const wrongVersion = validateFormSubmission(consentForm, {
      email: "a@b.co",
      consent: { granted: true, version: "v0" },
    });
    expect(wrongVersion.valid).toBe(false);
    if (wrongVersion.valid) return;
    expect(wrongVersion.errors).toContainEqual(
      expect.objectContaining({ field: "consent", code: "consent_version_mismatch" }),
    );
  });

  it("defaults the consent timestamp when the client omits it", () => {
    const result = validateFormSubmission(
      {
        title: "Newsletter",
        fields: [
          { key: "email", type: "email", label: "Email" },
          {
            key: "consent",
            type: "consent",
            label: "Email me",
            consent: { purpose: "marketing", version: "v1" },
          },
        ],
      },
      { email: "a@b.co", consent: { granted: true, version: "v1" } },
    );
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    const answer = result.data.consent as { at: string };
    expect(Number.isNaN(Date.parse(answer.at))).toBe(false);
  });
});

describe("resolveFieldLabel", () => {
  const label = { en: "Email", fr: "Courriel", "pt-BR": "E-mail" };

  it("returns a plain string for every locale", () => {
    expect(resolveFieldLabel("Email", "fr")).toBe("Email");
  });

  it("picks the exact locale, then the base language, then the fallback", () => {
    expect(resolveFieldLabel(label, "fr")).toBe("Courriel");
    expect(resolveFieldLabel(label, "pt-BR")).toBe("E-mail");
    expect(resolveFieldLabel(label, "pt-PT")).toBe("Email");
    expect(resolveFieldLabel(label, "de")).toBe("Email");
  });

  it("falls back to any non-empty label when the fallback locale is absent", () => {
    expect(resolveFieldLabel({ fr: "Courriel" }, "de", "en")).toBe("Courriel");
  });
});

describe("localized field labels in a form definition", () => {
  it("accepts a locale map and rejects an empty one", () => {
    const withMap = {
      title: "Localized",
      fields: [{ key: "email", type: "email", label: { en: "Email", fr: "Courriel" } }],
    };
    expect(validateFormDefinition(withMap)).toEqual({ valid: true });
    expect(
      validateFormDefinition({
        title: "Empty map",
        fields: [{ key: "email", type: "email", label: {} }],
      }).valid,
    ).toBe(false);
  });

  it("uses the default label in validation messages, not [object Object]", () => {
    const result = validateFormSubmission(
      {
        title: "Localized",
        fields: [
          {
            key: "email",
            type: "email",
            label: { en: "Email address", fr: "Adresse" },
            required: true,
          },
        ],
      },
      {},
    );
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.message).toBe("Email address is required");
  });
});

describe("fieldChecks", () => {
  it("derives the browser checks from the same definition", () => {
    const checks = fieldChecks({
      key: "name",
      type: "text",
      label: "Name",
      required: true,
      constraints: { minLength: 2, maxLength: 40 },
    });
    expect(checks.map((c) => c.type)).toEqual(["required", "minLength", "maxLength"]);
  });

  it("adds the right type check per field type", () => {
    expect(fieldChecks({ key: "e", type: "email", label: "Email" }).map((c) => c.type)).toEqual([
      "email",
    ]);
    expect(fieldChecks({ key: "u", type: "url", label: "URL" }).map((c) => c.type)).toEqual([
      "url",
    ]);
    expect(fieldChecks({ key: "n", type: "number", label: "N" }).map((c) => c.type)).toEqual([
      "numeric",
    ]);
  });
});

describe("identifyingAnswer and consentAnswers", () => {
  it("finds the first email and phone", () => {
    const form: FormDefinition = {
      title: "x",
      fields: [
        { key: "email", type: "email", label: "Email" },
        { key: "phone", type: "phone", label: "Phone" },
      ],
    };
    expect(identifyingAnswer(form, { email: "a@b.co", phone: "+15551234567" })).toEqual({
      email: "a@b.co",
      phone: "+15551234567",
    });
  });

  it("returns granted consents only", () => {
    const answers = consentAnswers(baseForm, {
      consent: { granted: true, version: "v1", at: "2026-11-24T12:00:00.000Z" },
    });
    expect(answers).toEqual([
      { key: "consent", purpose: "marketing", version: "v1", at: "2026-11-24T12:00:00.000Z" },
    ]);
  });
});

describe("defaultFormPresentation", () => {
  it("wraps every field in a FormBlock with bound state", () => {
    const spec = defaultFormPresentation(baseForm, {
      submitLabel: "Send",
      successMessage: "Thanks",
    }) as {
      root: string;
      elements: Record<
        string,
        { type: string; props: Record<string, unknown>; children?: string[] }
      >;
    };
    expect(spec.root).toBe("form");
    expect(spec.elements.form?.type).toBe("FormBlock");
    expect(spec.elements.form?.children).toHaveLength(baseForm.fields.length + 1);
    expect(spec.elements["field-0-name"]?.props.value).toEqual({ $bindState: "/form/name" });
    expect(spec.elements["field-0-name"]?.type).toBe("Input");
    expect(spec.elements["field-1-email"]?.type).toBe("Input");
    expect(spec.elements["field-2-topic"]?.type).toBe("Select");
    expect(spec.elements["field-4-startDate"]?.type).toBe("FieldDate");
    expect(spec.elements["field-6-consent"]?.type).toBe("FieldConsent");
  });
});

/**
 * The capture types' sibling boundaries (RFC-FORM-003 sections 3.1-3.5).
 *
 * These are the cases that make the wire and the validator agree about the two *reference* types: a file answer is
 * a claim the server finalizes (never bytes), a payment answer is the server's own record (never the request's), and
 * the capture settings have to be publishable, not merely storable.
 */
describe("file and payment fields", () => {
  const fileField = {
    key: "cv",
    type: "file" as const,
    label: "Your CV",
    file: { maxBytes: 4096, allowedMimes: ["image/png"] },
  };
  const paymentField = {
    key: "deposit",
    type: "payment" as const,
    label: "Deposit",
    price: { amountMinor: 2500, currency: "USD" },
  };

  it("accepts the two reference field types and maps them to catalogue blocks", () => {
    const definition: FormDefinition = {
      title: "Apply",
      fields: [{ key: "email", type: "email", label: "Email" }, fileField, paymentField],
    };
    expect(validateFormDefinition(definition)).toEqual({ valid: true });
    const spec = defaultFormPresentation(definition, {
      submitLabel: "Send",
      successMessage: "Thanks",
    }) as { elements: Record<string, { type: string }> };
    expect(spec.elements["field-1-cv"]?.type).toBe("FieldFile");
    expect(spec.elements["field-2-deposit"]?.type).toBe("FieldPayment");
  });

  it("requires a positive integer price and an ISO currency on a payment field", () => {
    const invalid = validateFormDefinition({
      title: "Pay",
      fields: [
        { key: "email", type: "email", label: "Email" },
        { key: "deposit", type: "payment", label: "Deposit" },
      ],
    });
    expect(invalid.valid).toBe(false);
    if (invalid.valid) return;
    expect(invalid.errors.map((error) => error.code)).toContain("price_required");
    expect(invalid.errors.map((error) => error.code)).toContain("price_currency");

    const zero = validateFormDefinition({
      title: "Pay",
      fields: [
        { key: "email", type: "email", label: "Email" },
        {
          key: "deposit",
          type: "payment",
          label: "Deposit",
          price: { amountMinor: 0, currency: "USD" },
        },
      ],
    });
    expect(zero.valid).toBe(false);
  });

  it("refuses `required: true` on a payment field: the visitor never answers it", () => {
    const result = validateFormDefinition({
      title: "Pay",
      fields: [
        { key: "email", type: "email", label: "Email" },
        { ...paymentField, required: true },
      ],
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((error) => error.code)).toContain("payment_not_required");
  });

  it("bounds the file policy: a ceiling over the platform maximum and a malformed allowlist are refused", () => {
    const tooBig = validateFormDefinition({
      title: "Apply",
      fields: [
        { key: "email", type: "email", label: "Email" },
        { ...fileField, file: { maxBytes: MAX_FILE_BYTES + 1 } },
      ],
    });
    expect(tooBig.valid).toBe(false);
    if (!tooBig.valid) {
      expect(tooBig.errors.map((error) => error.code)).toContain("invalid_file_policy");
    }
    const noMimes = validateFormDefinition({
      title: "Apply",
      fields: [
        { key: "email", type: "email", label: "Email" },
        { ...fileField, file: { allowedMimes: [] } },
      ],
    });
    expect(noMimes.valid).toBe(false);
  });

  it("refuses a payment answer supplied by the browser", () => {
    const definition: FormDefinition = {
      title: "Pay",
      fields: [{ key: "email", type: "email", label: "Email", required: true }, paymentField],
    };
    const result = validateFormSubmission(definition, {
      email: "ada@example.com",
      deposit: {
        checkoutId: "mine",
        provider: "x",
        amountMinor: 1,
        currency: "USD",
        state: "paid",
      },
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((error) => error.code)).toContain("not_client_writable");
  });

  it("validates a file answer as the ticket keys it claims, not as a value", () => {
    const definition: FormDefinition = {
      title: "Apply",
      fields: [{ key: "email", type: "email", label: "Email", required: true }, fileField],
    };
    const accepted = validateFormSubmission(definition, {
      email: "ada@example.com",
      cv: { assets: [{ assetKey: "forms/org/form/cv/t1" }] },
    });
    expect(accepted.valid).toBe(true);
    if (accepted.valid) {
      expect(accepted.data.cv).toEqual({ assets: [{ assetKey: "forms/org/form/cv/t1" }] });
    }

    // An entry with no key is not a reference the server can resolve.
    const bad = validateFormSubmission(definition, {
      email: "ada@example.com",
      cv: { assets: [{ fileName: "cv.png" }] },
    });
    expect(bad.valid).toBe(false);
    if (!bad.valid) expect(bad.errors.map((error) => error.code)).toContain("invalid_asset");

    // More files than the field allows.
    const tooMany = validateFormSubmission(
      {
        ...definition,
        fields: [definition.fields[0]!, { ...fileField, constraints: { maxFiles: 1 } }],
      },
      {
        email: "ada@example.com",
        cv: { assets: [{ assetKey: "a" }, { assetKey: "b" }] },
      },
    );
    expect(tooMany.valid).toBe(false);
    if (!tooMany.valid)
      expect(tooMany.errors.map((error) => error.code)).toContain("too_many_files");
  });

  it("publishes one default allowlist that the asset writer accepts (no text family without magic bytes)", () => {
    expect(DEFAULT_ALLOWED_UPLOAD_MIMES).toEqual([
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "application/pdf",
    ]);
    expect(DEFAULT_ALLOWED_UPLOAD_MIMES.some((mime) => mime.startsWith("text/"))).toBe(false);
  });
});

describe("retention window", () => {
  // RFC-FORM-003 §5.2 rule 4 / §6: retention is a form setting, bounded where it is authored.
  const withRetention = (retentionDays: unknown) => ({
    title: "Retention",
    fields: [{ key: "email", type: "email" as const, label: "Email" }],
    settings: { retentionDays },
  });

  it("accepts a window inside the bounds", () => {
    expect(validateFormDefinition(withRetention(30))).toEqual({ valid: true });
    expect(validateFormDefinition(withRetention(MAX_RETENTION_DAYS))).toEqual({ valid: true });
  });

  it("refuses zero days (a form that purges its own responses) and the century case", () => {
    for (const days of [0, -5, MAX_RETENTION_DAYS + 1, 1.5, "30"]) {
      const result = validateFormDefinition(withRetention(days));
      expect(result.valid, `retentionDays=${String(days)}`).toBe(false);
      if (result.valid) continue;
      expect(result.errors.map((error) => error.field)).toContain("settings.retentionDays");
    }
  });
});

describe("double opt-in and partial capture settings", () => {
  const marketingFields = [
    { key: "email", type: "email" as const, label: "Email", required: true },
    {
      key: "consent",
      type: "consent" as const,
      label: "Email me",
      consent: { purpose: "marketing", version: "v1" },
    },
  ];

  it("refuses double opt-in on a form that is not a marketing form", () => {
    const result = validatePublishableForm({
      title: "Plain",
      fields: marketingFields,
      settings: { doubleOptIn: true },
    });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((error) => error.code)).toContain("double_opt_in_requires_marketing");
  });

  it("accepts double opt-in on a marketing form with a consent block", () => {
    expect(
      validatePublishableForm({
        title: "Newsletter",
        fields: marketingFields,
        settings: { marketing: true, doubleOptIn: true },
      }),
    ).toEqual({ valid: true });
  });

  it("carries the partial-capture settings through the definition validator", () => {
    expect(
      validateFormDefinition({
        title: "Application",
        fields: marketingFields,
        settings: {
          partialCapture: { enabled: true, notice: "We save your progress.", retentionDays: 30 },
          resumeTtlDays: 7,
          spamHeuristics: "log",
        },
      }),
    ).toEqual({ valid: true });
  });
});

describe("validateExportPresets", () => {
  const valid = [
    {
      key: "all_columns",
      name: "Everything",
      columns: "all",
      statuses: ["submitted", "paid", "awaiting_payment"],
    },
    {
      key: "contacts-30d",
      name: "Contacts, last 30 days",
      columns: "contact",
      range: { lastDays: 30 },
    },
  ];

  it("accepts a named all-columns preset and a contact preset with a rolling window", () => {
    expect(validateExportPresets(valid)).toEqual({ valid: true });
  });

  it("refuses a duplicate key, a bad key and an unnamed preset", () => {
    const result = validateExportPresets([
      { key: "dupe", name: "One", columns: "all" },
      { key: "dupe", name: "", columns: "all" },
      { key: "Bad Key", name: "Three", columns: "all" },
      { key: "no_columns", name: "Four", columns: "everything" },
    ]);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((error) => error.code)).toEqual(
      expect.arrayContaining(["duplicate_key", "name_required", "invalid_key", "invalid_columns"]),
    );
  });

  it("refuses a contact export that names partial or spam rows (RFC-FORM-003 §5.2 rule 5)", () => {
    const result = validateExportPresets([
      {
        key: "bad_contacts",
        name: "Leads",
        columns: "contact",
        statuses: ["submitted", "partial"],
      },
    ]);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.code).toBe("contact_preset_restricted");
    expect(result.errors[0]?.message).toContain("partial");
  });

  it("refuses an incoherent date window", () => {
    const result = validateExportPresets([
      {
        key: "window",
        name: "Window",
        columns: "all",
        range: { from: "2026-02-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z" },
      },
      {
        key: "both",
        name: "Both",
        columns: "all",
        range: { lastDays: 7, from: "2026-01-01T00:00:00.000Z" },
      },
      { key: "bad_date", name: "Bad date", columns: "all", range: { from: "yesterday" } },
    ]);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((error) => error.code)).toEqual([
      "invalid_range",
      "invalid_range",
      "invalid_range",
    ]);
  });

  it("caps the number of presets a form may hold", () => {
    const many = Array.from({ length: 11 }, (_, index) => ({
      key: `preset_${index}`,
      name: `Preset ${index}`,
      columns: "all" as const,
    }));
    const result = validateExportPresets(many);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors[0]?.code).toBe("too_many");
  });
});

describe("the password gate's stored secret", () => {
  /** A hash as the server writes one: scrypt, a random salt, the parameters beside the digest. */
  const stored = {
    algorithm: "scrypt" as const,
    salt: "q83vEjRWeJA=",
    hash: "5h1Z8m0n2p4q6r8s0t2u4v6w8x0y2z4a6b8c0d2e4f6=",
    n: 16_384,
    r: 8,
    p: 1,
    keylen: 32,
  };

  it("accepts the hashed shape the write path stores", () => {
    expect(isFormPasswordSecret(stored)).toBe(true);
    const result = validateFormDefinition({ ...baseForm, settings: { password: stored } });
    expect(result.valid).toBe(true);
  });

  it("refuses a plaintext password in a form document", () => {
    // The whole reason the type exists: a password in a document is read by every admin screen, round-tripped by the
    // editor and frozen into a snapshot. The storage gate refuses it where it is authored.
    const result = validateFormDefinition({ ...baseForm, settings: { password: "hunter2" } });
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((error) => error.code)).toContain("invalid_password_secret");
    expect(result.errors[0]?.field).toBe("settings.password");
    // The message never echoes the value: it is the credential.
    expect(JSON.stringify(result.errors)).not.toContain("hunter2");
  });

  it("refuses a malformed digest: an unsupported algorithm, a bad salt, a non-power-of-two cost", () => {
    expect(isFormPasswordSecret({ ...stored, algorithm: "argon2id" })).toBe(false);
    expect(isFormPasswordSecret({ ...stored, salt: "not base64!" })).toBe(false);
    expect(isFormPasswordSecret({ ...stored, hash: "" })).toBe(false);
    // scrypt's N is a table size; 15000 is not a power of two and the runtime would refuse it, not honour it.
    expect(isFormPasswordSecret({ ...stored, n: 15_000 })).toBe(false);
    expect(isFormPasswordSecret({ ...stored, n: PASSWORD_SECRET_BOUNDS.maxN + 1 })).toBe(false);
    expect(isFormPasswordSecret({ ...stored, keylen: 8 })).toBe(false);
    expect(isFormPasswordSecret({ ...stored, r: 0 })).toBe(false);
    expect(isFormPasswordSecret(null)).toBe(false);
    expect(isFormPasswordSecret([stored])).toBe(false);
  });

  it("lets a form carry other settings beside the gate", () => {
    const result = validateFormDefinition({
      ...baseForm,
      settings: { password: stored, closedMessage: "Members only.", retentionDays: 30 },
    });
    expect(result.valid).toBe(true);
  });
});
