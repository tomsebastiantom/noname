import { describe, expect, it } from "vitest";
import { resolveFieldLabel } from "./form-text";
import {
  consentAnswers,
  defaultFormPresentation,
  type FormDefinition,
  fieldChecks,
  identifyingAnswer,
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
