import { evaluateForm, runFormLogicTests } from "@noname/documents";
import { beforeEach, describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { FormLogicError } from "./errors";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

/**
 * RFC-FORM-002 at the seam that matters: the submit handler.
 *
 * The client knows what it rendered; the server must not care. Every case here submits a payload the *server* then
 * judges on its own derivation — the accepted branch, the forged hidden answer, the missing required visible
 * answer, the stored ending and the frozen arithmetic of an older version.
 */

const ORG = "org-1";

const branched = {
  title: "Spring intake",
  fields: [
    { key: "name", type: "text" as const, label: "Name", required: true },
    { key: "email", type: "email" as const, label: "Email", required: true },
    {
      key: "topic",
      type: "select" as const,
      label: "Topic",
      options: [
        { value: "studio", label: "Studio" },
        { value: "tuition", label: "Tuition" },
      ],
    },
    {
      key: "amount",
      type: "number" as const,
      label: "Amount",
      visibleIf: { all: [{ field: "topic", operator: "equals" as const, value: "tuition" }] },
    },
    {
      key: "startDate",
      type: "date" as const,
      label: "Start date",
      required: true,
      visibleIf: { all: [{ field: "topic", operator: "equals" as const, value: "tuition" }] },
    },
    {
      key: "notes",
      type: "longText" as const,
      label: "Notes",
      requiredIf: { all: [{ field: "topic", operator: "equals" as const, value: "studio" }] },
    },
  ],
  computed: [
    {
      key: "deposit",
      label: "Deposit due",
      expression: { mul: [{ field: "amount" }, 0.25] },
      showToRespondent: true,
    },
  ],
  endings: [
    {
      key: "tuition-track",
      title: "Your tuition estimate",
      visibleIf: { all: [{ field: "topic", operator: "equals" as const, value: "tuition" }] },
      redirectPath: "/tuition",
    },
    { key: "thanks", title: "Thank you", default: true },
  ],
};

describe("form logic at submit", () => {
  let docs: ReturnType<typeof memoryStorage>;
  let forms: ReturnType<typeof createFormsService>;
  let repo: ReturnType<typeof memorySubmissions>;
  let service: ReturnType<typeof createFormSubmissionsService>;
  let formId: string;
  let version: number;

  beforeEach(async () => {
    docs = memoryStorage();
    forms = createFormsService({ storage: docs });
    repo = memorySubmissions();
    service = createFormSubmissionsService({ forms, submissions: repo });
    const created = await forms.create(ORG, { ...branched, slug: "spring-intake" });
    formId = created.id;
    version = (await forms.publish(ORG, created.id)).revision;
  });

  function control(clientKey = "client-1") {
    return { honeypot: "", elapsedMs: MIN_FILL_MS + 1000, clientKey };
  }

  const studioAnswers = { name: "Ada", email: "ada@example.com", topic: "studio", notes: "hello" };

  it("accepts the visible branch and records only what was visible", async () => {
    const result = await service.submit(
      ORG,
      { formId, formVersion: version, answers: studioAnswers, control: control() },
      { idempotencyKey: "k1" },
    );
    expect(result.status).toBe("submitted");
    const row = repo.rows[0];
    expect(row?.data).toEqual(studioAnswers);
    expect(row?.logic?.visible).toEqual(["name", "email", "topic", "notes"]);
    expect(row?.logic?.ending).toBe("thanks");
  });

  it("rejects an answer to a hidden field with a code the client can act on", async () => {
    const attempt = service.submit(
      ORG,
      {
        formId,
        formVersion: version,
        answers: { ...studioAnswers, amount: 2400, startDate: "2026-12-01" },
        control: control("k2"),
      },
      { idempotencyKey: "k2" },
    );
    await expect(attempt).rejects.toBeInstanceOf(FormLogicError);
    await expect(attempt).rejects.toMatchObject({
      code: "HIDDEN_FIELD_ANSWERED",
      details: { fields: ["amount", "startDate"] },
    });
    expect(repo.rows).toHaveLength(0);
  });

  it("drops the hidden answer instead when the form's policy says so, and stores only visible answers", async () => {
    await forms.update(ORG, formId, { settings: { hiddenFieldPolicy: "drop" } });
    version = (await forms.publish(ORG, formId)).revision;

    const result = await service.submit(
      ORG,
      {
        formId,
        formVersion: version,
        answers: { ...studioAnswers, amount: 2400 },
        control: control("k3"),
      },
      { idempotencyKey: "k3" },
    );
    expect(result.status).toBe("submitted");
    expect(repo.rows[0]?.data).toEqual(studioAnswers);
    expect(repo.rows[0]?.logic?.computed).toEqual({});
  });

  it("treats the browser's control keys as transport, not as answers", async () => {
    const result = await service.submit(
      ORG,
      {
        formId,
        formVersion: version,
        answers: { ...studioAnswers, __hp: "", __clientKey: "c" },
        control: control("control-keys"),
      },
      { idempotencyKey: "control-keys" },
    );
    expect(result.status).toBe("submitted");
    expect(repo.rows[0]?.data).toEqual(studioAnswers);
  });

  it("requires a field only while it is visible", async () => {
    // `startDate` is required, but hidden on the studio branch: omitting it is correct.
    await expect(
      service.submit(
        ORG,
        { formId, formVersion: version, answers: studioAnswers, control: control("k4") },
        { idempotencyKey: "k4" },
      ),
    ).resolves.toMatchObject({ status: "submitted" });

    // On the tuition branch it is visible and missing: rejected.
    await expect(
      service.submit(
        ORG,
        {
          formId,
          formVersion: version,
          answers: { name: "Ada", email: "ada@example.com", topic: "tuition" },
          control: control("k5"),
        },
        { idempotencyKey: "k5" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("returns the authoritative computed value and ending, and matches what it stored to the cent", async () => {
    const tuition = {
      name: "Ada",
      email: "ada@example.com",
      topic: "tuition",
      amount: 2400,
      startDate: "2026-12-01",
    };
    const result = await service.submit(
      ORG,
      { formId, formVersion: version, answers: tuition, control: control("k6") },
      { idempotencyKey: "k6" },
    );
    expect(result.ending).toBe("tuition-track");
    expect(result.computed).toEqual({ deposit: 600 });
    expect(repo.rows[0]?.logic).toEqual({
      visible: ["name", "email", "topic", "amount", "startDate", "notes"],
      computed: { deposit: 600 },
      ending: "tuition-track",
    });
  });

  it("does not store a total it could not compute", async () => {
    const results = await service.submit(
      ORG,
      {
        formId,
        formVersion: version,
        answers: {
          name: "Ada",
          email: "ada@example.com",
          topic: "tuition",
          startDate: "2026-12-01",
        },
        control: control("k7"),
      },
      { idempotencyKey: "k7" },
    );
    expect(results.computed).toEqual({});
  });

  it("refuses a forward reference at publish, so the graph stays acyclic", async () => {
    const forward = {
      title: "Forward",
      fields: [
        { key: "email", type: "email", label: "Email" },
        {
          key: "detail",
          type: "text",
          label: "Detail",
          visibleIf: { all: [{ field: "later", operator: "exists" as const }] },
        },
        { key: "later", type: "text", label: "Later" },
      ],
    };
    // The draft gate refuses it too, so a stored draft cannot hold a condition publish will reject.
    await expect(forms.create(ORG, forward)).rejects.toBeInstanceOf(ValidationError);

    // And a row that predates the rule (written straight to storage) still cannot be published.
    const legacy = await forms.create(ORG, {
      title: "Legacy",
      fields: [
        { key: "email", type: "email", label: "Email" },
        { key: "later", type: "text", label: "Later" },
      ],
    });
    await docs.updateDocument(ORG, legacy.id, {
      title: "Legacy",
      fields: forward.fields,
      slug: "legacy",
      revision: 0,
    });
    await expect(forms.publish(ORG, legacy.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses to publish a form whose own fixture fails", async () => {
    const failing = {
      name: "studio branch",
      data: { topic: "studio" },
      expect: { visible: ["name"], ending: "thanks" },
    };
    await expect(
      forms.create(ORG, { ...branched, title: "With fixtures", logicTests: [failing] }),
    ).rejects.toBeInstanceOf(ValidationError);

    // The same fixture written to storage without passing the gate: publish still refuses it.
    const legacy = await forms.create(ORG, { ...branched, title: "Later edit" });
    await docs.updateDocument(ORG, legacy.id, {
      title: "Later edit",
      fields: branched.fields,
      slug: "later-edit",
      computed: branched.computed,
      endings: branched.endings,
      logicTests: [failing],
      revision: 0,
    });
    await expect(forms.publish(ORG, legacy.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it("validates an old submission against the logic of its own version", async () => {
    // v2 drops `notes` entirely and keeps a single default ending.
    await forms.update(ORG, formId, {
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
      computed: [],
      endings: [{ key: "thanks", title: "Thank you", default: true }],
    });
    const v2 = (await forms.publish(ORG, formId)).revision;
    expect(v2).toBe(version + 1);

    // A tab still on v1 posts v1 answers: accepted, and recorded with v1's ending.
    const atV1 = await service.submit(
      ORG,
      { formId, formVersion: version, answers: studioAnswers, control: control("v1") },
      { idempotencyKey: "v1" },
    );
    expect(atV1.ending).toBe("thanks");
    expect(repo.rows[0]?.formVersion).toBe(version);

    // A v2 client that sends `notes` is answering a question that no longer exists.
    await expect(
      service.submit(
        ORG,
        { formId, formVersion: v2, answers: studioAnswers, control: control("v2") },
        { idempotencyKey: "v2" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("exports the ending and the computed values with each row's own version", async () => {
    await service.submit(
      ORG,
      {
        formId,
        formVersion: version,
        answers: {
          name: "Ada",
          email: "ada@example.com",
          topic: "tuition",
          amount: 2400,
          startDate: "2026-12-01",
        },
        control: control("csv-1"),
      },
      { idempotencyKey: "csv-1" },
    );
    const { csv } = await service.exportCsv(ORG, formId);
    const [header, row] = csv.replace(/^\uFEFF/, "").split("\r\n");
    expect(header).toContain('"form_version"');
    expect(header).toContain('"Ending"');
    expect(header).toContain('"Computed: Deposit due"');
    expect(row).toContain('"tuition-track"');
    expect(row).toContain('"600"');
  });

  it("serves the frozen revision a submission is validated against, not the edited draft (P1-2)", async () => {
    // A published form is edited without republishing: the row is still `published`, its fields now differ from
    // the frozen contract of the revision it stamps. Serving the row would show a respondent one contract and
    // validate the answer against another.
    await forms.update(ORG, formId, {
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
        {
          key: "amount",
          type: "number",
          label: "Amount",
          visibleIf: { all: [{ field: "topic", operator: "equals" as const, value: "tuition" }] },
        },
        { key: "unpublished", type: "text", label: "Never published" },
      ],
    });

    const rendered = await service.render(ORG, "spring-intake");
    expect(rendered.closed).toBe(false);
    if (rendered.closed) return;
    expect(rendered.form.version).toBe(version);
    const frozen = await forms.resolveVersion(ORG, formId, version);
    expect(frozen).not.toBeNull();
    if (!frozen) return;
    // The served fields are the frozen snapshot's, and the draft edit is not visible to a visitor.
    expect(rendered.form.definition.fields.map((field) => field.key)).toEqual(
      frozen.definition.fields.map((field) => field.key),
    );
    expect(rendered.form.definition.fields.map((field) => field.key)).not.toContain("unpublished");

    // And the submission the visitor makes against what they were shown is accepted.
    await expect(
      service.submit(
        ORG,
        { formId, formVersion: version, answers: studioAnswers, control: control("frozen") },
        { idempotencyKey: "frozen" },
      ),
    ).resolves.toMatchObject({ status: "submitted" });
  });

  it("refuses to render a published form whose frozen revision is missing", async () => {
    const created = await forms.create(ORG, { ...branched, title: "No snapshot" });
    await forms.publish(ORG, created.id);
    // Remove the frozen revision, leaving a `published` row: serving the draft would be a lie.
    const snapshot = docs.rows.find((row) => row.type === "form_version" && row.key === created.id);
    if (snapshot) docs.rows.splice(docs.rows.indexOf(snapshot), 1);
    await expect(service.render(ORG, "no-snapshot")).rejects.toMatchObject({
      code: "FORM_VERSION_UNRESOLVED",
    });
  });

  it("refuses an export whose row was validated against a revision it cannot resolve", async () => {
    await service.submit(
      ORG,
      { formId, formVersion: version, answers: studioAnswers, control: control("lost") },
      { idempotencyKey: "lost" },
    );
    const snapshot = docs.rows.find((row) => row.type === "form_version" && row.key === formId);
    if (snapshot) docs.rows.splice(docs.rows.indexOf(snapshot), 1);
    // A file whose older rows were silently labelled with the current contract is worse than an error.
    await expect(service.exportCsv(ORG, formId)).rejects.toMatchObject({
      code: "FORM_VERSION_UNRESOLVED",
    });
  });

  it("saves and re-reads a form that declares no endings, as the panel sends it (P0)", async () => {
    // The admin normalises an untouched draft to `endings: []`; a legacy form has the same shape. This is the exact
    // body `saveBody` produces for such a draft, sent through the panel's action shape.
    const created = await forms.create(ORG, {
      title: "No endings",
      fields: [{ key: "email", type: "email", label: "Email", required: true }],
    });
    await expect(
      forms.update(ORG, created.id, {
        title: "No endings",
        description: null,
        fields: [{ key: "email", type: "email", label: "Email", required: true }],
        settings: {},
        steps: [],
        endings: [],
        computed: [],
        logicTests: [],
      }),
    ).resolves.toMatchObject({ revision: 0 });
    await expect(forms.publish(ORG, created.id)).resolves.toMatchObject({ revision: 1 });

    const rendered = await service.render(ORG, "no-endings");
    expect(rendered.closed).toBe(false);
    if (rendered.closed) return;
    expect(rendered.form.definition.endings ?? []).toEqual([]);
  });

  it("refuses a submission whose frozen revision is gone instead of falling back to the live row", async () => {
    // The live row can have been edited since it was published, so validating against it would judge the answers by
    // a contract the respondent never saw. No fallback: reload.
    const snapshot = docs.rows.find((row) => row.type === "form_version" && row.key === formId);
    if (snapshot) docs.rows.splice(docs.rows.indexOf(snapshot), 1);
    await expect(
      service.submit(
        ORG,
        { formId, formVersion: version, answers: studioAnswers, control: control("no-snapshot") },
        { idempotencyKey: "no-snapshot" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("stores an outcome band and re-derives it from the stored row", async () => {
    // L7: an ending may read a computed value. The band is stored, and the stored answers reproduce it.
    await forms.update(ORG, formId, {
      endings: [
        {
          key: "deposit-band",
          title: "Large deposit",
          visibleIf: { all: [{ field: "deposit", operator: "gte", value: 500 }] },
        },
        {
          key: "tuition-track",
          title: "Your tuition estimate",
          visibleIf: { all: [{ field: "topic", operator: "equals", value: "tuition" }] },
        },
        { key: "thanks", title: "Thank you", default: true },
      ],
    });
    const banded = (await forms.publish(ORG, formId)).revision;
    const submitted = await service.submit(
      ORG,
      {
        formId,
        formVersion: banded,
        answers: {
          name: "Ada",
          email: "ada@example.com",
          topic: "tuition",
          amount: 2400,
          startDate: "2026-12-01",
        },
        control: control("band"),
      },
      { idempotencyKey: "band" },
    );
    expect(submitted.ending).toBe("deposit-band");
    const row = repo.rows[0];
    expect(row?.logic?.ending).toBe("deposit-band");
  });

  it("keeps a dropped hidden answer out of the stored derivation (P1-A)", async () => {
    await forms.update(ORG, formId, { settings: { hiddenFieldPolicy: "drop" } });
    const dropped = (await forms.publish(ORG, formId)).revision;
    const submitted = await service.submit(
      ORG,
      {
        formId,
        formVersion: dropped,
        answers: { ...studioAnswers, amount: 2400 },
        control: control("dropped"),
      },
      { idempotencyKey: "dropped" },
    );
    const row = repo.rows[0];
    expect(row?.data).toEqual(studioAnswers);
    expect(submitted.computed).toEqual({});
    // Re-deriving from what was stored returns exactly what the response returned.
    const frozen = await forms.resolveVersion(ORG, formId, dropped);
    expect(frozen).not.toBeNull();
    if (!frozen) return;
    const again = evaluateForm({
      definition: frozen.definition,
      data: row?.data ?? {},
      mode: "validate",
    });
    expect(again.computed).toEqual(submitted.computed);
    expect(again.ending).toBe(submitted.ending);
  });

  it("the renderer and the submit handler derive the same thing (one evaluator, no drift)", async () => {
    // The claim RFC-FORM-002 §4.1 makes, asserted at the seam: the browser's `preview` result and the row the
    // server stores are the same derivation over the same data and the same pinned version.
    const answers = {
      name: "Ada",
      email: "ada@example.com",
      topic: "tuition",
      amount: 2400,
      startDate: "2026-12-01",
    };
    const snapshot = await forms.resolveVersion(ORG, formId, version);
    expect(snapshot).not.toBeNull();
    if (!snapshot) return;
    const rendered = evaluateForm({
      definition: snapshot.definition,
      data: answers,
      mode: "preview",
    });
    const submitted = await service.submit(
      ORG,
      { formId, formVersion: version, answers, control: control("agree") },
      { idempotencyKey: "agree" },
    );

    const row = repo.rows[0];
    expect(row?.logic).toEqual({
      visible: rendered.visible,
      computed: rendered.computed,
      ending: rendered.ending,
    });
    expect(submitted.ending).toBe(rendered.ending);
    expect(submitted.computed).toEqual(rendered.computed);
  });

  it("localizes every label a visitor can see, not only field labels", async () => {
    const localized = {
      // The form title is a plain string (it is admin copy); everything a visitor sees inside the form is localizable.
      title: "Spring intake",
      fields: [
        {
          key: "email",
          type: "email" as const,
          label: { en: "Email", fr: "Courriel" },
          required: true,
        },
        {
          key: "amount",
          type: "number" as const,
          label: { en: "Amount", fr: "Montant" },
        },
      ],
      steps: [
        { key: "one", title: { en: "About you", fr: "À propos" }, fields: ["email", "amount"] },
      ],
      computed: [
        {
          key: "deposit",
          label: { en: "Deposit", fr: "Acompte" },
          expression: { mul: [{ field: "amount" }, 0.25] },
          showToRespondent: true,
        },
      ],
      endings: [
        {
          key: "thanks",
          title: { en: "Thank you", fr: "Merci" },
          body: { en: `Thanks \${/form/email}`, fr: `Merci \${/form/email}` },
          default: true,
        },
      ],
    };
    const created = await forms.create(ORG, { ...localized, slug: "localized" });
    await forms.publish(ORG, created.id);

    const rendered = await service.render(ORG, "localized", "fr");
    expect(rendered.closed).toBe(false);
    if (rendered.closed) return;
    const definition = rendered.form.definition;
    expect(definition.fields.map((field) => field.label)).toEqual(["Courriel", "Montant"]);
    expect(definition.steps?.[0]?.title).toBe("À propos");
    expect(definition.computed?.[0]?.label).toBe("Acompte");
    expect(definition.endings?.[0]?.title).toBe("Merci");
    expect(definition.endings?.[0]?.body).toBe(`Merci \${/form/email}`);
  });

  it("keeps each version's own question set, labels and ending in the export", async () => {
    // One response against v1.
    await service.submit(
      ORG,
      { formId, formVersion: version, answers: studioAnswers, control: control("v1-row") },
      { idempotencyKey: "v1-row" },
    );
    // The operator edits the contract: `notes` becomes `referral`, and the ending changes.
    await forms.update(ORG, formId, {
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
        { key: "referral", type: "text", label: "How did you hear about us?" },
      ],
      computed: [],
      endings: [{ key: "thanks", title: "Thank you", default: true }],
    });
    const v2 = (await forms.publish(ORG, formId)).revision;
    await service.submit(
      ORG,
      {
        formId,
        formVersion: v2,
        answers: { name: "Grace", email: "grace@example.com", topic: "studio", referral: "friend" },
        control: control("v2-row"),
      },
      { idempotencyKey: "v2-row" },
    );

    const page = await service.list(ORG, { formId }, { limit: 50, position: null });
    // The admin labels each row with the definition it was validated against, not the current one.
    expect(page.definitions[`${formId}:${version}`]?.fields.map((field) => field.key)).toContain(
      "notes",
    );
    expect(page.definitions[`${formId}:${v2}`]?.fields.map((field) => field.key)).toContain(
      "referral",
    );

    const { csv } = await service.exportCsv(ORG, formId);
    const lines = csv.replace(/^\uFEFF/, "").split("\r\n");
    const header = lines[0] ?? "";
    // Both versions' fields are columns: nothing an earlier respondent answered can vanish from the export.
    expect(header).toContain('"Notes"');
    expect(header).toContain('"How did you hear about us?"');
    expect(header).toContain('"Ending"');
    const oldRow = lines.find((line) => line.includes('"Ada"')) ?? "";
    const newRow = lines.find((line) => line.includes('"Grace"')) ?? "";
    expect(oldRow).toContain(`"${version}"`);
    expect(oldRow).toContain('"hello"');
    expect(newRow).toContain(`"${v2}"`);
    expect(newRow).toContain('"friend"');
  });

  it("still passes the frozen version's own test table after the form changed", async () => {
    const created = await forms.create(ORG, {
      ...branched,
      title: "With fixtures",
      logicTests: [
        {
          name: "studio branch",
          data: { topic: "studio" },
          expect: {
            visible: ["name", "email", "topic", "notes"],
            ending: "thanks",
            computed: {},
          },
        },
        {
          name: "tuition branch",
          data: { topic: "tuition", amount: 2400 },
          expect: {
            visible: ["name", "email", "topic", "amount", "startDate", "notes"],
            ending: "tuition-track",
            computed: { deposit: 600 },
          },
        },
      ],
    });
    const first = (await forms.publish(ORG, created.id)).revision;

    // Edit the logic: the tuition ending no longer exists, and `deposit` is no longer computed.
    await forms.update(ORG, created.id, {
      computed: [],
      endings: [{ key: "thanks", title: "Thank you", default: true }],
      logicTests: [],
    });
    await forms.publish(ORG, created.id);

    const frozen = await forms.resolveVersion(ORG, created.id, first);
    expect(frozen).not.toBeNull();
    if (!frozen) return;
    // Every fixture the operator recorded for v1 still describes v1 — that is what "the table passes for both
    // versions" means, and it is why the fixtures are frozen with the contract.
    expect(runFormLogicTests(frozen.definition).map((result) => result.passed)).toEqual([
      true,
      true,
    ]);
  });
});
