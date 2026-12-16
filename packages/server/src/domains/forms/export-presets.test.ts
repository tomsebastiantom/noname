import { beforeEach, describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

/**
 * Export presets (RFC-FORM-003 §6): a named columns+filter pair applied **server-side** to the submissions CSV.
 *
 * The tests are about the three places a preset can lie: the filter must run in the query (a filter after the row cap
 * reports "not truncated" while dropping rows), the column selection must come from the preset rather than the
 * browser, and a status list that is present but empty must never be treated as "no filter" (that is how a contacts
 * export leaked partials and spam). The contact rule from §5.2 rule 5 is asserted at both ends — the validator and the
 * export itself.
 */

const ORG = "org-1";
const DAY_MS = 86_400_000;

const fields = [
  { key: "name", type: "text" as const, label: "Name" },
  { key: "email", type: "email" as const, label: "Email", required: true },
  { key: "phone", type: "phone" as const, label: "Phone" },
  {
    key: "consent",
    type: "consent" as const,
    label: "Email me",
    consent: { purpose: "marketing", version: "v1" },
  },
];

describe("form export presets", () => {
  let docs: ReturnType<typeof memoryStorage>;
  let forms: ReturnType<typeof createFormsService>;
  let repo: ReturnType<typeof memorySubmissions>;
  let service: ReturnType<typeof createFormSubmissionsService>;
  let formId: string;
  let formVersion: number;

  const answer = (email: string) => ({
    name: "Ada",
    email,
    phone: "+15551234567",
    consent: { granted: true, version: "v1", at: "2026-11-24T12:00:00.000Z" },
  });

  const control = (clientKey: string, honeypot = "") => ({
    honeypot,
    elapsedMs: MIN_FILL_MS + 1000,
    clientKey,
  });

  async function submit(email: string, clientKey: string): Promise<string> {
    const result = await service.submit(
      ORG,
      { formId, formVersion, answers: answer(email), control: control(clientKey) },
      { idempotencyKey: clientKey },
    );
    return result.submissionId;
  }

  beforeEach(async () => {
    docs = memoryStorage();
    forms = createFormsService({ storage: docs });
    repo = memorySubmissions();
    service = createFormSubmissionsService({ forms, submissions: repo });
    const created = await forms.create(ORG, {
      title: "Spring intake",
      fields,
      settings: { marketing: true, partialCapture: { enabled: true } },
    });
    formId = created.id;
    const published = await forms.publish(ORG, created.id);
    formVersion = published.revision;
  });

  async function seed(): Promise<{ submittedId: string; oldId: string }> {
    const submittedId = await submit("ada@example.com", "s1");
    const oldId = await submit("old@example.com", "s2");
    // One response from 60 days ago, so a rolling window has something to exclude.
    const old = repo.rows.find((row) => row.id === oldId);
    if (old) old.createdAt = new Date(Date.now() - 60 * DAY_MS);
    await service.savePartial(ORG, {
      formId,
      formVersion,
      answers: {
        email: "half@example.com",
        // The consent block is enforced even for a partial (validateConsent is unconditional), so a half-finished
        // row still needs it — recorded as a gap against RFC-FORM-003 §5.2 rule 3, not changed here.
        consent: { granted: true, version: "v1", at: "2026-11-24T12:00:00.000Z" },
      },
      control: { clientKey: "p1" },
      step: 1,
    });
    await service.submit(
      ORG,
      { formId, formVersion, answers: answer("bot@example.com"), control: control("bot1", "bot") },
      { idempotencyKey: "bot1" },
    );
    return { submittedId, oldId };
  }

  async function savePresets(): Promise<void> {
    await forms.saveExportPreset(ORG, formId, {
      key: "everything",
      name: "Everything",
      columns: "all",
    });
    await forms.saveExportPreset(ORG, formId, {
      key: "contacts",
      name: "Contacts",
      columns: "contact",
    });
    await forms.saveExportPreset(ORG, formId, {
      key: "month",
      name: "Last 30 days",
      columns: "all",
      range: { lastDays: 30 },
    });
  }

  it("exports a saved preset's columns and filter without a republish", async () => {
    await seed();
    await savePresets();

    const result = await service.exportCsv(ORG, formId, { preset: "contacts" });
    const lines = result.csv.replace(/^\uFEFF/, "").split("\r\n");
    expect(result.preset).toBe("contacts");
    expect(result.columns).toBe("contact");
    expect(lines[0]).toBe('"id","created_at","status","Email","Phone","form_version"');
    // Responses only: the partial half and the spam row are not contacts.
    expect(result.rowCount).toBe(2);
    expect(lines.map((line) => line.split(",")[2])).not.toContain('"partial"');
    expect(lines.map((line) => line.split(",")[2])).not.toContain('"spam"');
  });

  it("applies a rolling window in the query, before the row cap", async () => {
    await seed();
    await savePresets();

    const windowed = await service.exportCsv(ORG, formId, { preset: "month" });
    expect(windowed.rowCount).toBe(1);

    // Two responses exist; with the window one is excluded *before* the cap, so a cap of 1 is not "truncated".
    // Filtering after the read would have fetched 2 rows first and reported truncation.
    const capped = await service.exportCsv(ORG, formId, { preset: "month", limit: 1 });
    expect(capped.rowCount).toBe(1);
    expect(capped.truncated).toBe(false);

    const unfiltered = await service.exportCsv(ORG, formId, { limit: 1 });
    expect(unfiltered.rowCount).toBe(1);
    expect(unfiltered.truncated).toBe(true);
  });

  it("defaults to the responses, not every row in the table", async () => {
    await seed();
    const result = await service.exportCsv(ORG, formId);
    const statuses = result.csv
      .replace(/^\uFEFF/, "")
      .split("\r\n")
      .slice(1)
      .map((line) => line.split(",")[2]);
    expect(statuses).toEqual(['"submitted"', '"submitted"']);
    expect(result.preset).toBeNull();
    expect(result.columns).toBe("all");
  });

  it("treats an empty inline status list as the default, never as every row", async () => {
    await seed();
    // The P1 shape: `?columns=contact&statuses=,` used to arrive as `[]` and mean "no clause" = every status.
    const result = await service.exportCsv(ORG, formId, { columns: "contact", statuses: [] });
    expect(result.rowCount).toBe(2);
    const rows = result.csv
      .replace(/^\uFEFF/, "")
      .split("\r\n")
      .slice(1);
    expect(rows.every((line) => line.includes('"submitted"'))).toBe(true);
  });

  it("refuses a status that is not exportable, such as `deleted`", async () => {
    await seed();
    await expect(
      service.exportCsv(ORG, formId, { statuses: ["submitted", "deleted"] }),
    ).rejects.toThrow(/not an exportable status/);
  });

  it("upserts one preset and leaves the operator's other presets alone", async () => {
    await savePresets();
    // The admin's copy may be stale; a save is one key, never a replacement list.
    await forms.saveExportPreset(ORG, formId, {
      key: "contacts",
      name: "Contacts (renamed)",
      columns: "contact",
    });
    const presets = await forms.readExportPresets(ORG, formId);
    expect(presets.map((preset) => preset.key)).toEqual(["everything", "contacts", "month"]);
    expect(presets.find((preset) => preset.key === "contacts")?.name).toBe("Contacts (renamed)");
  });

  it("deletes one preset and is idempotent", async () => {
    await savePresets();
    expect(
      (await forms.deleteExportPreset(ORG, formId, "month")).map((preset) => preset.key),
    ).toEqual(["everything", "contacts"]);
    expect(
      (await forms.deleteExportPreset(ORG, formId, "month")).map((preset) => preset.key),
    ).toEqual(["everything", "contacts"]);
  });

  it("skips a drifted preset on read and keeps the valid ones", async () => {
    await savePresets();
    const row = docs.rows.find((entry) => entry.id === formId);
    if (!row) throw new Error("form row missing");
    // A row written by an older build (or a hand edit): the read path must not 500 the whole list, and must not hand
    // the invalid entry to the export either.
    row.data.exportPresets = [
      { key: "Bad Key", name: "", columns: "all" },
      { key: "contacts", name: "Contacts", columns: "contact" },
    ];
    const presets = await forms.readExportPresets(ORG, formId);
    expect(presets.map((preset) => preset.key)).toEqual(["contacts"]);
  });

  it("refuses an unknown preset by name and lists the ones that exist", async () => {
    await seed();
    await savePresets();
    await expect(service.exportCsv(ORG, formId, { preset: "nope" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(service.exportCsv(ORG, formId, { preset: "nope" })).rejects.toThrow(
      /available: everything, contacts, month/,
    );
  });

  it("refuses a contact export that names partial rows, even through an inline query", async () => {
    await seed();
    // The saved document cannot hold this preset...
    await expect(
      forms.saveExportPreset(ORG, formId, {
        key: "leaky",
        name: "Leaky",
        columns: "contact",
        statuses: ["partial"],
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    // ...and the inline query cannot bypass the rule either.
    await expect(
      service.exportCsv(ORG, formId, { columns: "contact", statuses: ["partial"] }),
    ).rejects.toThrow(/contact export cannot include 'partial'/);
  });

  it("keeps saved presets when the form definition is edited", async () => {
    await savePresets();
    await forms.update(ORG, formId, { title: "Spring intake (renamed)" });
    const presets = await forms.readExportPresets(ORG, formId);
    expect(presets.map((preset) => preset.key)).toEqual(["everything", "contacts", "month"]);
  });

  it("validates a preset at the storage gate, not only in the panel", async () => {
    await expect(
      forms.saveExportPreset(ORG, formId, {
        key: "broken",
        name: "Broken",
        columns: "contact",
        range: { lastDays: 0 },
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await forms.readExportPresets(ORG, formId)).toEqual([]);
  });

  it("counts every lifecycle status for the admin's filter, including partial", async () => {
    await seed();
    const counts = await service.counts(ORG, formId);
    expect(counts).toEqual({
      total: 4,
      submitted: 2,
      partial: 1,
      spam: 1,
      awaiting_payment: 0,
      paid: 0,
    });
    const page = await service.list(ORG, { formId }, { limit: 50, position: null });
    expect(page.counts).toEqual(counts);
  });
});
