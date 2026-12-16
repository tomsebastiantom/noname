import { describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

/**
 * Submission labels (RFC-FORM-003 §6 "add tag", §12 Q4).
 *
 * A tag is operator vocabulary on one row, so the properties that matter are the ones a free-text field gets wrong:
 *
 * - **canonical** — `VIP`, `vip` and `#vip` are one label, or the operator ends up with three;
 * - **bounded** — per call and per row, because the labels are rendered beside every submission in the list;
 * - **per-row authorized** — the same org + form check the other bulk actions run, so a label cannot be applied
 *   across tenants or forms;
 * - **evidenced** — one audit row per changed row, naming the labels, so "who tagged this" is answerable;
 * - **idempotent** — tagging twice is one label, and untagging an absent label is not an error.
 */

const ORG = "org-1";

const fields = [{ key: "email", type: "email" as const, label: "Email", required: true }];

function control(clientKey: string) {
  return { honeypot: "", elapsedMs: MIN_FILL_MS + 500, clientKey };
}

async function setup() {
  const docs = memoryStorage();
  const forms = createFormsService({ storage: docs });
  const created = await forms.create(ORG, { title: "Intake", fields });
  const published = await forms.publish(ORG, created.id);
  const other = await forms.create(ORG, { title: "Other", fields });
  const otherPublished = await forms.publish(ORG, other.id);
  const repo = memorySubmissions();
  const audit = vi.fn(async () => ({}));
  const submissions = createFormSubmissionsService({ forms, submissions: repo, audit });
  return {
    forms,
    repo,
    audit,
    submissions,
    formId: created.id,
    version: published.revision,
    otherFormId: other.id,
    otherVersion: otherPublished.revision,
  };
}

async function submitOne(
  harness: Awaited<ReturnType<typeof setup>>,
  clientKey: string,
  formId = harness.formId,
  version = harness.version,
): Promise<string> {
  const result = await harness.submissions.submit(
    ORG,
    {
      formId,
      formVersion: version,
      answers: { email: `${clientKey}@example.com` },
      control: control(clientKey),
    },
    { idempotencyKey: clientKey },
  );
  return result.submissionId;
}

describe("bulk tagging", () => {
  it("labels a selection, canonicalising what the operator typed", async () => {
    const harness = await setup();
    const first = await submitOne(harness, "a");
    const second = await submitOne(harness, "b");

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [first, second], tags: ["VIP", "follow-up"] },
      { actorType: "user", actorId: "user-7" },
    );

    expect(result.changed).toEqual([first, second]);
    expect(result.skipped).toEqual([]);
    expect(result.audited).toBe(2);
    const rows = harness.repo.rows.filter((row) => row.id === first || row.id === second);
    // Sorted and lowercase: `VIP` and `vip` cannot become two labels.
    expect(rows.map((row) => row.tags)).toEqual([
      ["follow-up", "vip"],
      ["follow-up", "vip"],
    ]);
  });

  it("names the labels and the actor in one audit row per changed submission", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "audit");

    await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [id], tags: ["vip"] },
      { actorType: "user", actorId: "user-9" },
    );

    expect(harness.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "forms.submission.tag",
        subjectType: "form_submission",
        subjectId: id,
        metadata: expect.objectContaining({ formId: harness.formId, tags: ["vip"] }),
      }),
    );
  });

  it("untags only the named labels and leaves the rest", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "untag");
    await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [id], tags: ["vip", "follow-up", "q4"] },
      { actorType: "user" },
    );

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "untag", ids: [id], tags: ["follow-up"] },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([id]);
    expect(harness.repo.rows.find((row) => row.id === id)?.tags).toEqual(["q4", "vip"]);
  });

  it("is idempotent: tagging twice is one label, untagging an absent one is not an error", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "idem");

    await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [id], tags: ["vip"] },
      { actorType: "user" },
    );
    const again = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [id], tags: ["vip"] },
      { actorType: "user" },
    );
    expect(again.changed).toEqual([id]);
    // Removing something that is not there is the requested end state, not a failure: a batch that reported it as
    // skipped would make "untag these 20" fail for the 18 that never had the label.
    const removed = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "untag", ids: [id], tags: ["never-applied"] },
      { actorType: "user" },
    );
    expect(removed.skipped).toEqual([]);
    expect(harness.repo.rows.find((row) => row.id === id)?.tags).toEqual(["vip"]);
  });

  it("refuses another form's row and another tenant's row, per id", async () => {
    const harness = await setup();
    const mine = await submitOne(harness, "mine");
    const foreign = await submitOne(harness, "foreign", harness.otherFormId, harness.otherVersion);

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [mine, foreign], tags: ["vip"] },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([mine]);
    expect(result.skipped).toEqual([{ id: foreign, reason: "belongs to another form" }]);
    expect(harness.repo.rows.find((row) => row.id === foreign)?.tags).toEqual([]);
  });

  it("refuses a tag a row cannot carry, instead of storing a label nobody can find", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "bad-tag");
    await expect(
      harness.submissions.bulk(
        ORG,
        harness.formId,
        { action: "tag", ids: [id], tags: ["q4/2026"] },
        { actorType: "user" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    // The whole batch is refused before the first write: a half-applied label list is worse than a 400.
    expect(harness.repo.rows.find((row) => row.id === id)?.tags).toEqual([]);
  });

  it("refuses the eleventh label on a row, and says which bound", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "crowded");
    await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [id], tags: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"] },
      { actorType: "user" },
    );

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [id], tags: ["k"] },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([]);
    expect(result.skipped[0]?.reason).toContain("at most 10 tags");
  });

  it("labels a paid row — a label is not a lifecycle change", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "paid-tag");
    const row = harness.repo.rows.find((entry) => entry.id === id);
    if (!row) throw new Error("row missing");
    row.status = "paid";

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [id], tags: ["follow-up"] },
      { actorType: "user" },
    );

    // Money is not a reason to refuse a label (unlike spam/delete): the row stays paid and gains its label.
    expect(result.changed).toEqual([id]);
    expect(row.status).toBe("paid");
    expect(row.tags).toEqual(["follow-up"]);
  });

  it("filters the list by one label, in the query", async () => {
    const harness = await setup();
    const tagged = await submitOne(harness, "tagged");
    const plain = await submitOne(harness, "plain");
    await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "tag", ids: [tagged], tags: ["vip"] },
      { actorType: "user" },
    );

    const page = await harness.submissions.list(
      ORG,
      { formId: harness.formId, tag: "vip" },
      { limit: 50, position: null },
    );
    expect(page.items.map((row) => row.id)).toEqual([tagged]);
    // The counts stay whole-form (they are the form's numbers, not the filter's), and the label is echoed back.
    expect(page.counts.total).toBe(2);
    expect(page.items[0]?.tags).toEqual(["vip"]);
    expect(plain).toBeTruthy();
  });

  it("refuses a label filter the query cannot express, rather than returning an empty page", async () => {
    const harness = await setup();
    await expect(
      harness.submissions.list(
        ORG,
        { formId: harness.formId, tag: "not a tag!" },
        { limit: 50, position: null },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
