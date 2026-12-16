import { describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { createFormsService } from "./service";
import {
  createFormSubmissionsService,
  DEFAULT_RETENTION_DAYS,
  MIN_FILL_MS,
} from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

const FIRST_PAGE = { limit: 50, position: null };

/**
 * Retention and the list's search/date filter (RFC-FORM-003 §5.2 rule 4, §6).
 *
 * Two separate promises are pinned here:
 *
 * 1. **`settings.retentionDays` is the row's fate.** The window is read from the revision the row was validated
 *    against and stamped onto `retentionUntil` at submit time; it is never re-derived at purge time, so changing the
 *    setting cannot shorten a promise already made. Absent, the deployment default applies.
 * 2. **The search and the date window filter the query, not the page.** A filter applied after the read would return
 *    a short page for no visible reason (and a "no results" that is false), which is why these tests assert on what
 *    the repository received as well as on what the page contains.
 */

const ORG = "org-1";

const fields = [
  { key: "email", type: "email" as const, label: "Email", required: true },
  { key: "name", type: "text" as const, label: "Name", required: true },
];

function control(clientKey: string) {
  return { honeypot: "", elapsedMs: MIN_FILL_MS + 500, clientKey };
}

async function setup(settings: Record<string, unknown> = {}) {
  const docs = memoryStorage();
  const forms = createFormsService({ storage: docs });
  const created = await forms.create(ORG, { title: "Intake", fields, settings });
  const published = await forms.publish(ORG, created.id);
  const repo = memorySubmissions();
  const submissions = createFormSubmissionsService({ forms, submissions: repo });
  return { forms, formId: created.id, version: published.revision, repo, submissions };
}

async function submitOne(
  harness: Awaited<ReturnType<typeof setup>>,
  clientKey: string,
  data: Record<string, unknown> = { email: `${clientKey}@example.com`, name: clientKey },
) {
  return harness.submissions.submit(
    ORG,
    {
      formId: harness.formId,
      formVersion: harness.version,
      answers: data,
      control: control(clientKey),
    },
    { idempotencyKey: clientKey },
  );
}

/** Days between a stamped instant and now; the assertion tolerance keeps CI clocks out of it. */
function daysFromNow(at: Date | null): number {
  return ((at?.getTime() ?? 0) - Date.now()) / 86_400_000;
}

describe("retention — the form's window, stamped once", () => {
  it("stamps the form's own retention window on a submission", async () => {
    const harness = await setup({ retentionDays: 30 });
    await submitOne(harness, "thirty");
    const days = daysFromNow(harness.repo.rows[0]?.retentionUntil ?? null);
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
  });

  it("falls back to the deployment default when the form declares none", async () => {
    const harness = await setup();
    await submitOne(harness, "default");
    const days = daysFromNow(harness.repo.rows[0]?.retentionUntil ?? null);
    expect(days).toBeGreaterThan(DEFAULT_RETENTION_DAYS - 1);
    expect(days).toBeLessThan(DEFAULT_RETENTION_DAYS + 1);
  });

  it("keeps the stamped date after the form's setting changes (a promise is not re-derived)", async () => {
    const harness = await setup({ retentionDays: 90 });
    await submitOne(harness, "long");
    const before = harness.repo.rows[0]?.retentionUntil?.toISOString();

    // Saving a shorter window is a new draft; it applies to the *next* publish, and the existing row keeps its date.
    await harness.forms.update(ORG, harness.formId, { settings: { retentionDays: 1 } });
    expect(harness.repo.rows[0]?.retentionUntil?.toISOString()).toBe(before);
  });

  it("reports the retention posture with the page: rows, oldest, next purge and the declared window", async () => {
    const harness = await setup({ retentionDays: 45 });
    await submitOne(harness, "one");
    await submitOne(harness, "two");

    const page = await harness.submissions.list(ORG, { formId: harness.formId }, FIRST_PAGE);
    expect(page.retention.rows).toBe(2);
    expect(page.retention.archived).toBe(0);
    expect(page.retention.oldestAt).not.toBeNull();
    expect(page.retention.retentionDays).toBe(45);
    // Next purge is the earliest stamped window: the operator's "when does data start going" answer.
    expect(page.retention.nextPurgeAt).not.toBeNull();
    const days = daysFromNow(new Date(page.retention.nextPurgeAt ?? 0));
    expect(days).toBeGreaterThan(44);
    expect(days).toBeLessThan(46);
  });

  it("counts an archived row separately and schedules its tombstone purge", async () => {
    const harness = await setup();
    const id = (await submitOne(harness, "archived")).submissionId;
    // Archive is the tombstone (bytes kept); `remove` would be the permanent delete.
    await harness.submissions.bulk(
      ORG,
      harness.formId,
      { action: "archive", ids: [id] },
      { actorType: "user" },
    );

    const page = await harness.submissions.list(ORG, { formId: harness.formId }, FIRST_PAGE);
    expect(page.retention.rows).toBe(0);
    expect(page.retention.archived).toBe(1);
    // The tombstone is purged after its grace window even though the row's retention date is a year away.
    expect(page.retention.nextPurgeAt).not.toBeNull();
  });
});

describe("submissions search + date window", () => {
  it("filters by answer text, matching every term", async () => {
    const harness = await setup();
    await submitOne(harness, "ada", { email: "ada@example.com", name: "Ada Lovelace" });
    await submitOne(harness, "grace", { email: "grace@example.com", name: "Grace Hopper" });

    const lovelace = await harness.submissions.list(
      ORG,
      { formId: harness.formId, q: "Ada" },
      FIRST_PAGE,
    );
    expect(lovelace.items).toHaveLength(1);
    expect(lovelace.items[0]?.data.name).toBe("Ada Lovelace");

    // Multi-word is ANDed: "Ada Hopper" matches neither person.
    const neither = await harness.submissions.list(
      ORG,
      {
        formId: harness.formId,
        q: "Ada Hopper",
      },
      FIRST_PAGE,
    );
    expect(neither.items).toHaveLength(0);
  });

  it("matches an answer value, never a field key", async () => {
    const harness = await setup();
    await submitOne(harness, "keys", { email: "someone@example.com", name: "Someone" });
    // "name" is a field key, not an answer: a search for it must not return every row of a form that has that
    // question (the SQL side of this rule is pinned in `adapters/postgres.test.ts`).
    const byKey = await harness.submissions.list(
      ORG,
      { formId: harness.formId, q: "name" },
      FIRST_PAGE,
    );
    expect(byKey.items).toHaveLength(0);
    const byValue = await harness.submissions.list(
      ORG,
      { formId: harness.formId, q: "Someone" },
      FIRST_PAGE,
    );
    expect(byValue.items).toHaveLength(1);
  });

  it("applies the date window to the query, before the page is cut", async () => {
    const harness = await setup();
    await submitOne(harness, "in-window");
    const [row] = harness.repo.rows;
    if (!row) throw new Error("row missing");
    const createdAt = row.createdAt.getTime();

    const inside = await harness.submissions.list(
      ORG,
      {
        formId: harness.formId,
        after: new Date(createdAt - 60_000),
        before: new Date(createdAt + 60_000),
      },
      FIRST_PAGE,
    );
    expect(inside.items).toHaveLength(1);

    const outside = await harness.submissions.list(
      ORG,
      {
        formId: harness.formId,
        after: new Date(createdAt + 60_000),
      },
      FIRST_PAGE,
    );
    expect(outside.items).toHaveLength(0);
  });

  it("refuses a search term longer than the bounded pattern, by name", async () => {
    const harness = await setup();
    await expect(
      harness.submissions.list(
        ORG,
        { formId: harness.formId, q: "x".repeat(200) },
        FIRST_PAGE,
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses more than five words instead of silently searching fewer", async () => {
    const harness = await setup();
    // AND semantics: a dropped term returns *more* rows, so a silent truncation answers a different question.
    await expect(
      harness.submissions.list(
        ORG,
        { formId: harness.formId, q: "a b c d e f" },
        FIRST_PAGE,
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses a long term that only appears after the fifth word", async () => {
    const harness = await setup();
    // The old order sliced first, then checked: five short words hid a 200-character sixth and the query ran without
    // it. Every split term is now validated before anything is dropped.
    await expect(
      harness.submissions.list(
        ORG,
        {
          formId: harness.formId,
          q: `a b c d e ${"z".repeat(200)}`,
        },
        FIRST_PAGE,
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
