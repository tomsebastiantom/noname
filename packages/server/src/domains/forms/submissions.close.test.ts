import { describe, expect, it } from "vitest";
import { DomainError, NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

/**
 * §5.3's close conditions on the public surface (RFC-FORM-003 §5.3).
 *
 * The defect this file exists for: `render` resolved the form through `resolvePublished`, which only knows
 * `published` rows. So an **archived** form — the RFC's "manual pause", submissions preserved — was answered as a
 * 404, indistinguishable from a slug that never existed, and the configured closed page was never shown. A
 * never-published draft was a 404 too, when the honest answer is 409: the form exists, it is simply not live.
 *
 * The three answers are now distinct: archived → the closed page (410 semantics) with the operator's message,
 * draft → 409 `FORM_NOT_PUBLISHED`, unknown → 404.
 */

const ORG = "org-1";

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
  const created = await forms.create(ORG, {
    title: "Workshop",
    fields,
    settings: { closedMessage: "The workshop is full — join the waitlist." },
  });
  const published = await forms.publish(ORG, created.id);
  const repo = memorySubmissions();
  const submissions = createFormSubmissionsService({ forms, submissions: repo });
  return { forms, repo, submissions, formId: created.id, version: published.revision };
}

describe("close conditions — archived, draft and unknown are three answers", () => {
  it("renders the configured closed page for an archived form, never a 404", async () => {
    const { forms, submissions, formId } = await setup();
    await forms.archive(ORG, formId);

    const page = await submissions.render(ORG, "workshop");
    expect(page).toEqual({
      closed: true,
      reason: "archived",
      message: "The workshop is full — join the waitlist.",
    });
  });

  it("falls back to a closed-page message that differs from the response-cap one", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, { title: "No message", fields });
    await forms.publish(ORG, created.id);
    await forms.archive(ORG, created.id);
    const submissions = createFormSubmissionsService({ forms, submissions: memorySubmissions() });

    const page = await submissions.render(ORG, "no-message");
    expect(page.closed).toBe(true);
    if (page.closed) {
      expect(page.reason).toBe("archived");
      // "paused by the operator" and "reached its cap" must not read as the same sentence.
      expect(page.message).toContain("closed");
      expect(page.message).not.toContain("accepting responses");
    }
  });

  it("serves the message the respondent's revision froze, not a later draft edit", async () => {
    const { forms, submissions, formId } = await setup();
    // Settings are frozen with the published revision (RFC-FORM-001 §13.3), so editing the draft's closed message
    // after publish cannot change what a visitor sees for revision 1.
    await forms.update(ORG, formId, {
      settings: { closedMessage: "A message the visitor never saw." },
    });
    await forms.archive(ORG, formId);

    const page = await submissions.render(ORG, "workshop");
    expect(page.closed).toBe(true);
    if (page.closed) expect(page.message).toBe("The workshop is full — join the waitlist.");
  });

  it("answers 409 for a form that exists but was never published", async () => {
    const { submissions } = await setup();
    // A second form, deliberately left as a draft.
    const forms = createFormsService({ storage: memoryStorage() });
    const draft = await forms.create(ORG, { title: "Draft only", fields });
    const draftSubmissions = createFormSubmissionsService({
      forms,
      submissions: memorySubmissions(),
    });

    await expect(draftSubmissions.render(ORG, "draft-only")).rejects.toMatchObject({
      code: "FORM_NOT_PUBLISHED",
      httpStatus: 409,
    });
    expect(draft.status).toBe("draft");
    // The unknown case stays a 404: a link to nothing is different from a link to a draft.
    await expect(submissions.render(ORG, "no-such-form")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses a submit to an archived form with 410, not `not found`", async () => {
    const { forms, submissions, formId, version } = await setup();
    await forms.archive(ORG, formId);

    const failure = await submissions
      .submit(
        ORG,
        {
          formId,
          formVersion: version,
          answers: { email: "ada@example.com", name: "Ada" },
          control: control("archived-1"),
        },
        { idempotencyKey: "archived-1" },
      )
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DomainError);
    expect(failure).toMatchObject({ code: "FORM_ARCHIVED", httpStatus: 410 });
  });

  it("refuses a partial save to an archived form with the same 410", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, {
      title: "Capture",
      fields,
      settings: { partialCapture: { enabled: true } },
    });
    const published = await forms.publish(ORG, created.id);
    const submissions = createFormSubmissionsService({ forms, submissions: memorySubmissions() });
    await forms.archive(ORG, created.id);

    await expect(
      submissions.savePartial(ORG, {
        formId: created.id,
        formVersion: published.revision,
        answers: { email: "ada@example.com" },
        control: { clientKey: "archived-partial" },
      }),
    ).rejects.toMatchObject({ code: "FORM_ARCHIVED", httpStatus: 410 });
  });
});

describe("the date/time close condition (§5.3)", () => {
  const NOW = new Date("2026-12-05T12:00:00.000Z");

  async function dateClosed(closeAt: string, closedMessage = "Doors are closed.") {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, {
      title: "Timed",
      fields,
      settings: { closeAt, closedMessage },
    });
    const published = await forms.publish(ORG, created.id);
    const submissions = createFormSubmissionsService({
      forms,
      submissions: memorySubmissions(),
      now: () => NOW,
    });
    return { forms, submissions, formId: created.id, version: published.revision };
  }

  it("renders the operator's closed page once the instant has passed", async () => {
    const harness = await dateClosed("2026-12-05T11:00:00.000Z");
    expect(await harness.submissions.render(ORG, "timed")).toEqual({
      closed: true,
      reason: "closeAfter",
      message: "Doors are closed.",
    });
  });

  it("stays open before the instant", async () => {
    const harness = await dateClosed("2026-12-05T13:00:00.000Z");
    const page = await harness.submissions.render(ORG, "timed");
    expect(page.closed).toBe(false);
  });

  it("refuses a submit after the date, with the operator's message", async () => {
    const harness = await dateClosed("2026-12-05T11:00:00.000Z");
    await expect(
      harness.submissions.submit(
        ORG,
        {
          formId: harness.formId,
          formVersion: harness.version,
          answers: { email: "ada@example.com", name: "Ada" },
          control: control("too-late"),
        },
        { idempotencyKey: "too-late" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("reads the window from the revision the respondent saw, not a later draft edit", async () => {
    const harness = await dateClosed("2026-12-05T13:00:00.000Z");
    // Settings are frozen with the published revision: a draft edit that would close the form now does not affect
    // revision 1, which is what the visitor's page resolves.
    await harness.forms.update(ORG, harness.formId, {
      settings: { closeAt: "2026-12-05T11:00:00.000Z", closedMessage: "A message nobody saw." },
    });
    const page = await harness.submissions.render(ORG, "timed");
    expect(page.closed).toBe(false);
  });
});
