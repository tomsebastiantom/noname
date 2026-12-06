import { describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

/**
 * Bulk submissions operations (RFC-FORM-003 §6 "select → mark spam / delete").
 *
 * The properties pinned here are the ones a bulk surface gets wrong when it is written as "one update, one count":
 *
 * - **per-id authorization** — a row of another form (or another tenant) is skipped with a reason, never touched;
 * - **a paid row is not spam** — money is not junk, and relabelling it would remove it from the responses export;
 * - **archive keeps the files, delete removes them** — the two actions differ in exactly that way, and the RFC's
 *   acceptance list ("delete one person's data and prove the purge removed both") is the delete case;
 * - **one audit row per changed submission** — the trail answers per row, not per click;
 * - **a bounded batch** — the ceiling is enforced by the service as well as the route.
 */

const ORG = "org-1";
const OTHER_ORG = "org-2";

const fields = [
  { key: "email", type: "email" as const, label: "Email", required: true },
  { key: "name", type: "text" as const, label: "Name", required: true },
];

function control(clientKey: string) {
  return { honeypot: "", elapsedMs: MIN_FILL_MS + 500, clientKey };
}

async function setup() {
  const docs = memoryStorage();
  const forms = createFormsService({ storage: docs });
  const created = await forms.create(ORG, { title: "Intake", fields });
  const published = await forms.publish(ORG, created.id);
  // A second form in the same tenant: its rows must be out of reach of the first form's bulk call.
  const other = await forms.create(ORG, { title: "Other intake", fields });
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
  data: Record<string, unknown> = { email: `${clientKey}@example.com`, name: clientKey },
): Promise<string> {
  const result = await harness.submissions.submit(
    ORG,
    { formId, formVersion: version, answers: data, control: control(clientKey) },
    { idempotencyKey: clientKey },
  );
  return result.submissionId;
}

describe("bulk submissions", () => {
  it("marks a selection spam, with the operator's reason recorded on each row", async () => {
    const harness = await setup();
    const first = await submitOne(harness, "a");
    const second = await submitOne(harness, "b");

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "spam", ids: [first, second] },
      { actorType: "user", actorId: "user-7" },
    );

    expect(result.changed).toEqual([first, second]);
    expect(result.skipped).toEqual([]);
    expect(result.audited).toBe(2);
    const rows = harness.repo.rows.filter((row) => row.id === first || row.id === second);
    expect(rows.map((row) => row.status)).toEqual(["spam", "spam"]);
    expect(rows.every((row) => row.meta.spamReason === "operator")).toBe(true);
    expect(rows.every((row) => row.meta.spamMarkedBy === "user-7")).toBe(true);
  });

  it("writes one audit row per changed submission, naming the action and the actor", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "audit");

    await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "archive", ids: [id] },
      { actorType: "user", actorId: "user-9" },
    );

    expect(harness.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        action: "forms.submission.archive",
        actorType: "user",
        actorId: "user-9",
        subjectType: "form_submission",
        subjectId: id,
        metadata: expect.objectContaining({ formId: harness.formId, from: "submitted" }),
      }),
    );
  });

  it("refuses to relabel a paid submission as spam, and says why", async () => {
    const harness = await setup();
    const paid = await submitOne(harness, "paid");
    const row = harness.repo.rows.find((entry) => entry.id === paid);
    if (!row) throw new Error("row missing");
    row.status = "paid";

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "spam", ids: [paid] },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([]);
    expect(result.skipped).toEqual([{ id: paid, reason: "a paid submission is not spam" }]);
    expect(row.status).toBe("paid");
    expect(harness.audit).not.toHaveBeenCalled();
  });

  it("skips another form's row instead of acting on it, and reports that reason", async () => {
    const harness = await setup();
    const mine = await submitOne(harness, "mine");
    const foreign = await submitOne(harness, "foreign", harness.otherFormId, harness.otherVersion);

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "archive", ids: [mine, foreign] },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([mine]);
    expect(result.skipped).toEqual([{ id: foreign, reason: "belongs to another form" }]);
    // The foreign row is untouched — a bulk call scoped by the path's form must not reach across forms.
    expect(harness.repo.rows.find((row) => row.id === foreign)?.status).toBe("submitted");
  });

  it("skips another tenant's row (the repository scopes by org)", async () => {
    const harness = await setup();
    const mine = await submitOne(harness, "tenant");
    const row = harness.repo.rows.find((entry) => entry.id === mine);
    if (!row) throw new Error("row missing");
    row.orgId = OTHER_ORG;

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "spam", ids: [mine] },
      { actorType: "user" },
    );
    expect(result.changed).toEqual([]);
    expect(result.skipped[0]?.reason).toBe("not found in this workspace");
  });

  it("archives without deleting the files the answers reference", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "archive-files");
    const uploads = { purgeForSubmission: vi.fn(async () => 1) };
    const submissions = createFormSubmissionsService({
      forms: harness.forms,
      submissions: harness.repo,
      uploads: uploads as never,
    });

    await submissions.bulk(
      ORG,
      harness.formId,
      { action: "archive", ids: [id] },
      {
        actorType: "user",
      },
    );

    // Archive is reversible-by-retention: the row is hidden, its bytes stay until the sweep.
    expect(uploads.purgeForSubmission).not.toHaveBeenCalled();
    expect(harness.repo.rows.find((row) => row.id === id)?.status).toBe("deleted");
  });

  it("deletes permanently: the files go first, then the row", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "delete-now");
    const uploads = { purgeForSubmission: vi.fn(async () => 2) };
    const submissions = createFormSubmissionsService({
      forms: harness.forms,
      submissions: harness.repo,
      uploads: uploads as never,
      audit: harness.audit,
    });

    const result = await submissions.bulk(
      ORG,
      harness.formId,
      { action: "delete", ids: [id] },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([id]);
    expect(uploads.purgeForSubmission).toHaveBeenCalledWith(ORG, {
      email: "delete-now@example.com",
      name: "delete-now",
    });
    // The row is gone, not a tombstone: "delete one person's data" is a row + its bytes.
    expect(harness.repo.rows.map((row) => row.id)).not.toContain(id);
    expect(harness.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "forms.submission.delete",
        metadata: expect.objectContaining({ permanent: true }),
      }),
    );
  });

  it("refuses to delete a paid submission from a checkbox, and says to archive it", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "paid-delete");
    const row = harness.repo.rows.find((entry) => entry.id === id);
    if (!row) throw new Error("row missing");
    row.status = "paid";

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "delete", ids: [id] },
      { actorType: "user" },
    );

    // The same money rule as "mark spam": a paid row carries a settlement reference a refund or an audit may need.
    expect(result.changed).toEqual([]);
    expect(result.skipped).toEqual([
      {
        id,
        reason:
          "a settled or awaiting-payment submission is money — archive it instead, or force the delete to record the settlement",
      },
    ]);
    expect(harness.repo.rows.map((entry) => entry.id)).toContain(id);
  });

  it("keeps the accumulated outcome when one id fails mid-batch", async () => {
    const harness = await setup();
    const first = await submitOne(harness, "ok-first");
    const second = await submitOne(harness, "boom");
    let purges = 0;
    const uploads = {
      purgeForSubmission: vi.fn(async () => {
        purges += 1;
        if (purges === 2) throw new Error("bucket refused the delete");
        return 1;
      }),
    };
    const submissions = createFormSubmissionsService({
      forms: harness.forms,
      submissions: harness.repo,
      uploads: uploads as never,
    });

    const result = await submissions.bulk(
      ORG,
      harness.formId,
      { action: "delete", ids: [first, second] },
      { actorType: "user" },
    );

    // The batch is per-id: the id that changed is reported, the failure is named against its own id, and the whole
    // call is not a bare 500 that hides both.
    expect(result.changed).toEqual([first]);
    expect(result.skipped).toEqual([{ id: second, reason: "failed: bucket refused the delete" }]);
    // The failed row is a tombstone the sweep finishes, not a live row whose files are gone.
    expect(harness.repo.rows.find((entry) => entry.id === second)?.status).toBe("deleted");
  });

  it("reads the whole selection in one query, not one per id", async () => {
    const harness = await setup();
    const first = await submitOne(harness, "read-1");
    const second = await submitOne(harness, "read-2");
    const findByIds = vi.fn(harness.repo.findByIds);
    const findById = vi.fn(harness.repo.findById);
    const submissions = createFormSubmissionsService({
      forms: harness.forms,
      submissions: { ...harness.repo, findByIds, findById },
    });

    await submissions.bulk(
      ORG,
      harness.formId,
      { action: "spam", ids: [first, second] },
      { actorType: "user" },
    );

    expect(findByIds).toHaveBeenCalledWith(ORG, [first, second]);
    expect(findByIds).toHaveBeenCalledTimes(1);
    expect(findById).not.toHaveBeenCalled();
  });

  it("is idempotent over a duplicated selection: one row, one audit row", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "dup");

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "spam", ids: [id, id] },
      { actorType: "user" },
    );

    expect(result.requested).toBe(1);
    expect(result.changed).toEqual([id]);
    expect(result.audited).toBe(1);
  });

  it("refuses a batch above the ceiling, by name", async () => {
    const harness = await setup();
    const ids = Array.from({ length: 101 }, (_, index) => `sub-${index}`);
    await expect(
      harness.submissions.bulk(ORG, harness.formId, { action: "spam", ids }, { actorType: "user" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("still performs the writes when no audit sink is wired, and reports the gap", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "no-audit");
    const submissions = createFormSubmissionsService({
      forms: harness.forms,
      submissions: harness.repo,
    });

    const result = await submissions.bulk(
      ORG,
      harness.formId,
      { action: "spam", ids: [id] },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([id]);
    // `audited: 0` is the honest report: the trail does not have this row, and the response says so.
    expect(result.audited).toBe(0);
  });
});

/**
 * Forced deletion of a settled row (RFC-FORM-003 §6; the settlement decision the L17 residual named).
 *
 * The rule has two halves and both matter: a paid row is refused **by default**, because erasing a settlement
 * reference from a checkbox is how a refund becomes impossible to justify — and the operator may still do it, by
 * saying so, because a data-deletion request does not stop being lawful when the row was paid. What makes the escape
 * hatch acceptable is the trail: the forced delete records the amount, the currency and the flag, because the row —
 * the only other place those lived — is about to be gone.
 */
describe("forced deletion of a settled submission", () => {
  /** A row with a real settlement on it: a status alone would not prove the amount is carried. */
  function settle(harness: Awaited<ReturnType<typeof setup>>, id: string): void {
    const row = harness.repo.rows.find((entry) => entry.id === id);
    if (!row) throw new Error("row missing");
    row.status = "paid";
    row.payment = {
      provider: "stripe",
      checkoutId: `ch_${id}`,
      amountMinor: 12_500,
      currency: "USD",
      state: "paid",
      paidAt: new Date(),
      redirectUrl: null,
    };
  }

  it("refuses a paid row without force, and says to archive it instead", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "force-refused");
    settle(harness, id);

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "delete", ids: [id] },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([]);
    expect(result.skipped).toEqual([
      {
        id,
        reason:
          "a settled or awaiting-payment submission is money — archive it instead, or force the delete to record the settlement",
      },
    ]);
    expect(harness.repo.rows.map((row) => row.id)).toContain(id);
    expect(harness.audit).not.toHaveBeenCalled();
  });

  it("deletes it when the operator forces it, and the audit row carries the settlement", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "force-paid");
    settle(harness, id);

    const result = await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "delete", ids: [id], force: true },
      { actorType: "user", actorId: "user-3" },
    );

    expect(result.changed).toEqual([id]);
    // The row and its references are gone…
    expect(harness.repo.rows.map((row) => row.id)).not.toContain(id);
    // …and the trail is the only place the money now exists: amount, currency and the flag that explains why a
    // settled row was deleted at all.
    expect(harness.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "forms.submission.delete",
        actorId: "user-3",
        subjectId: id,
        metadata: expect.objectContaining({
          formId: harness.formId,
          from: "paid",
          permanent: true,
          force: true,
          amountMinor: 12_500,
          currency: "USD",
        }),
      }),
    );
  });

  it("records the flag as false for an unpaid row, so the trail distinguishes the two", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "force-unpaid");

    await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "delete", ids: [id] },
      { actorType: "user" },
    );

    const [entry] = (harness.audit.mock.calls[0] ?? []) as [{ metadata?: Record<string, unknown> }];
    expect(entry?.metadata).toMatchObject({ permanent: true, force: false });
    // No amount invents itself for a row that never had one.
    expect(entry?.metadata).not.toHaveProperty("amountMinor");
  });

  it("applies the same guard to the single-row delete, with a 409 that names the amount", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "row-delete");
    settle(harness, id);

    await expect(harness.submissions.remove(ORG, id)).rejects.toMatchObject({
      code: "FORM_SETTLEMENT_REQUIRED",
      httpStatus: 409,
      details: expect.objectContaining({ submissionId: id, amountMinor: 12_500, currency: "USD" }),
    });
    // Still there: a refused delete deletes nothing.
    expect(harness.repo.rows.map((row) => row.id)).toContain(id);

    // Forced, it goes — one word, one operation, one guard on both surfaces.
    const removed = await harness.submissions.remove(ORG, id, { force: true });
    expect(removed?.id).toBe(id);
    expect(harness.repo.rows.map((row) => row.id)).not.toContain(id);
  });

  it("writes the same settlement audit row from the single-row route, naming the actor", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "row-forced-audit");
    settle(harness, id);

    await harness.submissions.remove(ORG, id, {
      force: true,
      actor: { actorType: "user", actorId: "user-5" },
    });

    // The bulk action and the row action must leave the same trail, or "the delete is evidenced" is only true from
    // one of the two surfaces — which is the half-fix this test exists to prevent.
    expect(harness.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "forms.submission.delete",
        actorType: "user",
        actorId: "user-5",
        subjectType: "form_submission",
        subjectId: id,
        metadata: expect.objectContaining({
          formId: harness.formId,
          from: "paid",
          permanent: true,
          force: true,
          amountMinor: 12_500,
          currency: "USD",
        }),
      }),
    );
  });
});

/**
 * The trail is written **before** the irreversible step.
 *
 * A delete removes the row and its files — the only other place a settlement's amount and currency exist — so an audit
 * written afterwards can be lost by exactly the failure it describes (a crash or a sink outage between the two). The
 * ordering is the guarantee: the intent is on record first, and a sink that refuses means nothing was removed.
 */
describe("audit before delete", () => {
  function settle(harness: Awaited<ReturnType<typeof setup>>, id: string): void {
    const row = harness.repo.rows.find((entry) => entry.id === id);
    if (!row) throw new Error("row missing");
    row.status = "paid";
    row.payment = {
      provider: "stripe",
      checkoutId: `ch_${id}`,
      amountMinor: 4_900,
      currency: "EUR",
      state: "paid",
      paidAt: new Date(),
      redirectUrl: null,
    };
  }

  it("removes nothing when the audit sink refuses the delete", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "sink-refuses");
    settle(harness, id);
    const audit = vi.fn(async () => {
      throw new Error("evidence store unavailable");
    });
    const submissions = createFormSubmissionsService({
      forms: harness.forms,
      submissions: harness.repo,
      audit,
    });

    const result = await submissions.bulk(
      ORG,
      harness.formId,
      { action: "delete", ids: [id], force: true },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([]);
    expect(result.skipped[0]?.reason).toContain("audit trail refused the delete");
    // The row is still there: the trail could not be written, so the irreversible step did not run.
    expect(harness.repo.rows.map((row) => row.id)).toContain(id);
  });

  it("refuses a forced delete when no audit sink is wired at all", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "no-sink");
    settle(harness, id);
    const submissions = createFormSubmissionsService({
      forms: harness.forms,
      submissions: harness.repo,
    });

    const result = await submissions.bulk(
      ORG,
      harness.formId,
      { action: "delete", ids: [id], force: true },
      { actorType: "user" },
    );

    expect(result.changed).toEqual([]);
    expect(result.skipped[0]?.reason).toContain("needs an audit sink");
    expect(harness.repo.rows.map((row) => row.id)).toContain(id);
  });

  it("still deletes an unpaid row without a sink, and reports the gap", async () => {
    const harness = await setup();
    const id = await submitOne(harness, "plain-no-sink");
    const submissions = createFormSubmissionsService({
      forms: harness.forms,
      submissions: harness.repo,
    });

    const result = await submissions.bulk(
      ORG,
      harness.formId,
      { action: "delete", ids: [id] },
      { actorType: "user" },
    );

    // An ordinary delete was always allowed without a sink; the response's `audited: 0` is the visible gap.
    expect(result.changed).toEqual([id]);
    expect(result.audited).toBe(0);
  });
});
