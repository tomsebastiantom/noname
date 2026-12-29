import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { formDefinitionDigest } from "../../kernel/forms-digest";
import type { CreateFormInput } from "./ports";
import { createFormsService } from "./service";
import { memoryStorage } from "./test-storage";

const ORG = "org-1";

const validForm: CreateFormInput = {
  title: "Spring Pottery Intake",
  description: "Tell us what you want to make",
  fields: [
    { key: "name", type: "text", label: "Name", required: true },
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
  ],
};

describe("forms service", () => {
  let storage: ReturnType<typeof memoryStorage>;
  let forms: ReturnType<typeof createFormsService>;

  beforeEach(() => {
    storage = memoryStorage();
    forms = createFormsService({ storage });
  });

  it("creates a draft with a derived slug and revision 0", async () => {
    const form = await forms.create(ORG, validForm);
    expect(form.status).toBe("draft");
    expect(form.slug).toBe("spring-pottery-intake");
    expect(form.revision).toBe(0);
    expect(form.definition.fields).toHaveLength(3);
  });

  it("rejects an invalid definition", async () => {
    await expect(forms.create(ORG, { title: "Empty", fields: [] })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("rejects a duplicate slug", async () => {
    await forms.create(ORG, validForm);
    await expect(
      forms.create(ORG, { ...validForm, title: "Another", slug: "spring-pottery-intake" }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("updates a draft without changing its slug", async () => {
    const form = await forms.create(ORG, validForm);
    const updated = await forms.update(ORG, form.id, { title: "Summer Intake" });
    expect(updated.definition.title).toBe("Summer Intake");
    // The slug is the form's shared URL: renaming the form must not break links already sent out.
    expect(updated.slug).toBe("spring-pottery-intake");
    expect(updated.status).toBe("draft");
  });

  it("publishes, freezes a snapshot and resolves it", async () => {
    const form = await forms.create(ORG, validForm);
    const { form: published, revision } = await forms.publish(ORG, form.id);

    expect(revision).toBe(1);
    expect(published.status).toBe("published");
    expect(published.revision).toBe(1);

    const resolved = await forms.resolvePublished(ORG, "spring-pottery-intake");
    expect(resolved?.definition.fields).toHaveLength(3);
    expect(resolved?.form.id).toBe(form.id);

    const snapshot = await forms.resolveVersion(ORG, form.id, 1);
    expect(snapshot?.definition.title).toBe("Spring Pottery Intake");
    expect(snapshot?.frozenAt).toBeInstanceOf(Date);
  });

  it("keeps an old revision intact after the form is edited and republished", async () => {
    const form = await forms.create(ORG, validForm);
    await forms.publish(ORG, form.id);

    await forms.update(ORG, form.id, {
      fields: [
        { key: "email", type: "email", label: "Email", required: true },
        { key: "phone", type: "phone", label: "Phone" },
      ],
    });
    const { revision } = await forms.publish(ORG, form.id);
    expect(revision).toBe(2);

    const v1 = await forms.resolveVersion(ORG, form.id, 1);
    const v2 = await forms.resolveVersion(ORG, form.id, 2);
    expect(v1?.definition.fields.map((field) => field.key)).toEqual(["name", "email", "topic"]);
    expect(v2?.definition.fields.map((field) => field.key)).toEqual(["email", "phone"]);

    const resolved = await forms.resolvePublished(ORG, form.id);
    expect(resolved?.definition.fields.map((field) => field.key)).toEqual(["email", "phone"]);
    expect(resolved?.form.revision).toBe(2);
  });

  it("refuses to publish a form without an identifying field", async () => {
    const form = await forms.create(ORG, {
      title: "Notes",
      fields: [{ key: "note", type: "longText", label: "Note" }],
    });
    await expect(forms.publish(ORG, form.id)).rejects.toBeInstanceOf(ValidationError);
    expect(await forms.resolvePublished(ORG, form.id)).toBeNull();
  });

  it("refuses to publish a marketing form without consent", async () => {
    const form = await forms.create(ORG, {
      ...validForm,
      settings: { marketing: true },
    });
    await expect(forms.publish(ORG, form.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it("archives a form and stops resolving it publicly", async () => {
    const form = await forms.create(ORG, validForm);
    await forms.publish(ORG, form.id);
    const archived = await forms.archive(ORG, form.id);
    expect(archived.status).toBe("archived");
    expect(await forms.resolvePublished(ORG, form.id)).toBeNull();
  });

  it("finds a form by slug or id whatever its status — the render's three answers need the row", async () => {
    const form = await forms.create(ORG, validForm);
    // A draft resolves by both handles: "exists but not published" is a 409, and a null here would make it a 404.
    expect((await forms.getBySlugOrId(ORG, form.slug))?.status).toBe("draft");
    expect((await forms.getBySlugOrId(ORG, form.id))?.id).toBe(form.id);
    await forms.publish(ORG, form.id);
    await forms.archive(ORG, form.id);
    // Archived still resolves (the closed page), while `resolvePublished` correctly refuses to serve it as live.
    expect((await forms.getBySlugOrId(ORG, form.slug))?.status).toBe("archived");
    expect(await forms.resolvePublished(ORG, form.id)).toBeNull();
    // Unknown, and another tenant's id, are both absent.
    expect(await forms.getBySlugOrId(ORG, "no-such-form")).toBeNull();
    expect(await forms.getBySlugOrId("org-2", form.id)).toBeNull();
  });

  it("hides archived forms from the list", async () => {
    const a = await forms.create(ORG, validForm);
    const b = await forms.create(ORG, { ...validForm, title: "Second", slug: "second" });
    await forms.archive(ORG, a.id);
    const page = await forms.list(ORG, { limit: 50, position: null });
    expect(page.items.map((row) => row.id)).toEqual([b.id]);
  });

  it("refuses to update or publish an archived form", async () => {
    const form = await forms.create(ORG, validForm);
    await forms.archive(ORG, form.id);

    await expect(forms.update(ORG, form.id, { title: "Blocked edit" })).rejects.toThrow(
      "Archived documents are read-only",
    );
    await expect(forms.publish(ORG, form.id)).rejects.toThrow("Archived documents are read-only");
    expect((await forms.get(ORG, form.id))?.status).toBe("archived");
  });

  it("does not leak another tenant's form", async () => {
    const form = await forms.create(ORG, validForm);
    expect(await forms.get("org-2", form.id)).toBeNull();
    await expect(forms.publish("org-2", form.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("returns null for an unknown revision", async () => {
    const form = await forms.create(ORG, validForm);
    await forms.publish(ORG, form.id);
    expect(await forms.resolveVersion(ORG, form.id, 99)).toBeNull();
  });

  it("is idempotent about writing the same revision snapshot", async () => {
    const form = await forms.create(ORG, validForm);
    const first = await forms.publish(ORG, form.id);
    const second = await forms.publish(ORG, form.id);
    expect(first.revision).toBe(1);
    expect(second.revision).toBe(2);
    const snapshots = storage.rows.filter((row) => row.type === "form_version");
    expect(snapshots.map((row) => row.segment).sort()).toEqual(["r1", "r2"]);
  });
});

describe("the captcha publish gate", () => {
  const captchaForm = [
    { key: "email", type: "email" as const, label: "Email", required: true },
    { key: "name", type: "text" as const, label: "Name" },
  ];

  it("refuses to publish a captcha form where no verifier is configured", async () => {
    const forms = createFormsService({ storage: memoryStorage() });
    const created = await forms.create(ORG, {
      title: "Guarded",
      fields: captchaForm,
      settings: { captcha: { provider: "turnstile", siteKey: "site-key" } },
    });
    // The same shape as the payment gate: publishing a form that rejects every visitor is an outage, not a warning.
    await expect(forms.publish(ORG, created.id)).rejects.toThrow(/captcha/);
  });

  it("publishes once a verifier is configured", async () => {
    const forms = createFormsService({
      storage: memoryStorage(),
      captchaAvailable: () => true,
    });
    const created = await forms.create(ORG, {
      title: "Guarded",
      fields: captchaForm,
      settings: { captcha: { provider: "turnstile", siteKey: "site-key" } },
    });
    const published = await forms.publish(ORG, created.id);
    expect(published.revision).toBe(1);
  });
});

describe("forms service — baseHash on update", () => {
  it("refuses a save whose baseHash no longer matches the stored draft", async () => {
    const storage = memoryStorage();
    const forms = createFormsService({ storage });
    const form = await forms.create(ORG, validForm);
    await expect(
      forms.update(ORG, form.id, { title: "Concurrent rename" }, "0".repeat(64)),
    ).rejects.toMatchObject({ code: "FORM_PATCH_STALE", httpStatus: 409 });
  });

  it("accepts the save that names the current draft", async () => {
    const storage = memoryStorage();
    const forms = createFormsService({ storage });
    const form = await forms.create(ORG, validForm);
    const updated = await forms.update(
      ORG,
      form.id,
      { title: "Renamed with its own digest" },
      formDefinitionDigest(form.definition),
    );
    expect(updated.definition.title).toBe("Renamed with its own digest");
  });
});
