import { describe, expect, it } from "vitest";
import { NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";
import { verifyCaptureToken } from "./tokens";

const ORG = "org-1";

const fields = [
  { key: "email", type: "email" as const, label: "Email", required: true },
  { key: "name", type: "text" as const, label: "Name", required: true },
  { key: "notes", type: "longText" as const, label: "Notes" },
];

function control(clientKey: string) {
  return { honeypot: "", elapsedMs: MIN_FILL_MS + 500, clientKey };
}

async function setup(capture: { enabled: boolean } | undefined) {
  const docs = memoryStorage();
  const forms = createFormsService({ storage: docs });
  const created = await forms.create(ORG, {
    title: "Application",
    fields,
    settings: capture ? { partialCapture: capture } : {},
  });
  const published = await forms.publish(ORG, created.id);
  const repo = memorySubmissions();
  const submissions = createFormSubmissionsService({ forms, submissions: repo });
  return { forms, formId: created.id, version: published.revision, repo, submissions };
}

describe("partial capture — off by default, the same row, a shorter window", () => {
  it("refuses a partial when the form did not opt in", async () => {
    const { submissions, formId, version, repo } = await setup(undefined);
    await expect(
      submissions.savePartial(ORG, {
        formId,
        formVersion: version,
        answers: { email: "ada@example.com" },
        control: { clientKey: "part-1" },
        step: 1,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repo.rows).toHaveLength(0);
  });

  it("saves type-valid answers for an opted-in form, with a 30-day retention", async () => {
    const { submissions, formId, version, repo } = await setup({ enabled: true });
    const saved = await submissions.savePartial(ORG, {
      formId,
      formVersion: version,
      answers: { email: "ada@example.com" },
      control: { clientKey: "part-2" },
      step: 1,
    });
    expect(saved.status).toBe("partial");
    expect(saved.lastStep).toBe(1);
    const row = repo.rows[0];
    expect(row?.status).toBe("partial");
    expect(row?.meta.lastStep).toBe(1);
    const days = ((row?.retentionUntil?.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
  });

  it("does not enforce `required` on a partial — a half-filled page is not invalid", async () => {
    const { submissions, formId, version } = await setup({ enabled: true });
    // `name` (required) is missing and `notes` is empty: accepted, because the visitor is mid-form.
    const saved = await submissions.savePartial(ORG, {
      formId,
      formVersion: version,
      answers: { email: "ada@example.com" },
      control: { clientKey: "part-3" },
      step: 2,
    });
    expect(saved.status).toBe("partial");
  });

  it("still refuses an answer to a field this version does not have", async () => {
    const { submissions, formId, version } = await setup({ enabled: true });
    await expect(
      submissions.savePartial(ORG, {
        formId,
        formVersion: version,
        answers: { email: "ada@example.com", isAdmin: true },
        control: { clientKey: "part-4" },
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("completes **the same row** on submit and keeps one submission", async () => {
    const { submissions, formId, version, repo } = await setup({ enabled: true });
    const saved = await submissions.savePartial(ORG, {
      formId,
      formVersion: version,
      answers: { email: "ada@example.com" },
      control: { clientKey: "part-5" },
      step: 1,
    });
    const submitted = await submissions.submit(
      ORG,
      {
        formId,
        formVersion: version,
        answers: {
          email: "ada@example.com",
          name: "Ada",
        },
        control: control("part-5"),
      },
      { idempotencyKey: "part-5" },
    );
    expect(submitted.submissionId).toBe(saved.submissionId);
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]?.status).toBe("submitted");
    expect(repo.rows[0]?.submittedAt).toBeInstanceOf(Date);
    // The completed retention is the ordinary one, not the partial window.
    const days = ((repo.rows[0]?.retentionUntil?.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(360);
  });

  it("does not pull a completed submission back to partial from a stale tab", async () => {
    const { submissions, formId, version, repo } = await setup({ enabled: true });
    await submissions.submit(
      ORG,
      {
        formId,
        formVersion: version,
        answers: { email: "ada@example.com", name: "Ada" },
        control: control("part-6"),
      },
      { idempotencyKey: "part-6" },
    );
    const saved = await submissions.savePartial(ORG, {
      formId,
      formVersion: version,
      answers: { email: "ada@example.com" },
      control: { clientKey: "part-6" },
      step: 1,
    });
    expect(saved.status).toBe("partial");
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]?.status).toBe("submitted");
  });

  it("resumes from a signed token, at the step the visitor left", async () => {
    const { submissions, formId, version } = await setup({ enabled: true });
    const saved = await submissions.savePartial(ORG, {
      formId,
      formVersion: version,
      answers: { email: "ada@example.com" },
      control: { clientKey: "part-7" },
      step: 3,
    });
    const token = (await import("./tokens")).signCaptureToken({
      kind: "resume",
      orgId: ORG,
      formId,
      submissionId: saved.submissionId,
      clientKey: "part-7",
    });
    const resumed = await submissions.resume(ORG, token);
    expect(resumed.submissionId).toBe(saved.submissionId);
    expect(resumed.lastStep).toBe(3);
    expect(resumed.data.email).toBe("ada@example.com");
    expect(resumed.definition?.fields).toHaveLength(3);

    // A token minted for another tenant proves nothing on this host.
    await expect(submissions.resume("org-2", token)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses an expired or tampered resume token", async () => {
    const { submissions } = await setup({ enabled: true });
    const expired = (await import("./tokens")).signCaptureToken(
      { kind: "resume", orgId: ORG, formId: "f", submissionId: "s" },
      { ttlSeconds: -1 },
    );
    expect(verifyCaptureToken(expired, "resume")).toBeNull();
    await expect(submissions.resume(ORG, expired)).rejects.toBeInstanceOf(ValidationError);
    await expect(submissions.resume(ORG, "not-a-token")).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("close conditions — the contract branch that used to be a lie", () => {
  it("renders closed once the response cap is reached, and refuses the next submit", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, {
      title: "Workshop",
      fields,
      settings: { closeAfter: 1, closedMessage: "The workshop is full." },
    });
    const published = await forms.publish(ORG, created.id);
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({ forms, submissions: repo });

    // Before the cap: open.
    const before = await submissions.render(ORG, "workshop");
    expect(before.closed).toBe(false);

    await submissions.submit(
      ORG,
      {
        formId: created.id,
        formVersion: published.revision,
        answers: { email: "ada@example.com", name: "Ada" },
        control: control("close-1"),
      },
      { idempotencyKey: "close-1" },
    );

    const after = await submissions.render(ORG, "workshop");
    expect(after).toEqual({
      closed: true,
      reason: "closeAfter",
      message: "The workshop is full.",
    });
    await expect(
      submissions.submit(
        ORG,
        {
          formId: created.id,
          formVersion: published.revision,
          answers: { email: "bob@example.com", name: "Bob" },
          control: control("close-2"),
        },
        { idempotencyKey: "close-2" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("counts completed submissions, not partials, against the cap", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, {
      title: "Workshop",
      fields,
      settings: { closeAfter: 1, partialCapture: { enabled: true } },
    });
    const published = await forms.publish(ORG, created.id);
    const submissions = createFormSubmissionsService({ forms, submissions: memorySubmissions() });

    await submissions.savePartial(ORG, {
      formId: created.id,
      formVersion: published.revision,
      answers: { email: "ada@example.com" },
      control: { clientKey: "cap-partial" },
    });
    const state = await submissions.render(ORG, "workshop");
    expect(state.closed).toBe(false);
  });
});

describe("a partial is a write on a public path, so it is bounded", () => {
  it("refuses a payload over the byte cap", async () => {
    const { submissions, formId, version, repo } = await setup({ enabled: true });
    await expect(
      submissions.savePartial(ORG, {
        formId,
        formVersion: version,
        answers: { email: "ada@example.com", notes: "x".repeat(70 * 1024) },
        control: { clientKey: "big-partial" },
      }),
    ).rejects.toThrow(/bytes of answers/);
    expect(repo.rows).toHaveLength(0);
  });

  it("rate-limits saves per browser session, so a save-per-keystroke client is not a write amplifier", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, {
      title: "Application",
      fields,
      settings: { partialCapture: { enabled: true } },
    });
    const published = await forms.publish(ORG, created.id);
    let count = 0;
    const limited = createFormSubmissionsService({
      forms,
      submissions: memorySubmissions(),
      counter: {
        async increment() {
          count += 1;
          return count;
        },
      },
      limits: { partialPerWindow: 2, partialWindowMs: 60_000 },
    });
    const save = () =>
      limited.savePartial(ORG, {
        formId: created.id,
        formVersion: published.revision,
        answers: { email: "ada@example.com" },
        control: { clientKey: "burst" },
      });
    await save();
    await save();
    await expect(save()).rejects.toThrow(/too many saves/);
  });

  it("honours the form's own retention window instead of the platform default", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, {
      title: "Short",
      fields,
      settings: { partialCapture: { enabled: true, retentionDays: 3 } },
    });
    const published = await forms.publish(ORG, created.id);
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({ forms, submissions: repo });
    await submissions.savePartial(ORG, {
      formId: created.id,
      formVersion: published.revision,
      answers: { email: "ada@example.com" },
      control: { clientKey: "short" },
    });
    const days = ((repo.rows[0]?.retentionUntil?.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(2.9);
    expect(days).toBeLessThan(3.1);
  });
});
