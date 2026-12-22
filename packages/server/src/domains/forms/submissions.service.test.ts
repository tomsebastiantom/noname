import { beforeEach, describe, expect, it } from "vitest";
import { NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { createCursorCodec } from "../../kernel/http/pagination";
import type { SubmissionCursorPosition } from "./ports";
import { createFormsService } from "./service";
import {
  createFormSubmissionsService,
  FORM_SUBMISSION_LIST_CURSOR_KIND,
  formSubmissionListFingerprint,
  MIN_FILL_MS,
} from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

const ORG = "org-1";
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "k".repeat(32) }] });

const baseFields = [
  { key: "name", type: "text" as const, label: "Name", required: true },
  { key: "email", type: "email" as const, label: "Email", required: true },
  {
    key: "consent",
    type: "consent" as const,
    label: "Email me",
    consent: { purpose: "marketing", version: "v1" },
  },
];

describe("form submissions service", () => {
  let docs: ReturnType<typeof memoryStorage>;
  let forms: ReturnType<typeof createFormsService>;
  let repo: ReturnType<typeof memorySubmissions>;
  let service: ReturnType<typeof createFormSubmissionsService>;
  let formId: string;
  let publishedVersion: number;

  beforeEach(async () => {
    docs = memoryStorage();
    forms = createFormsService({ storage: docs });
    repo = memorySubmissions();
    service = createFormSubmissionsService({ forms, submissions: repo, cursorCodec });
    const created = await forms.create(ORG, {
      title: "Spring intake",
      fields: baseFields,
      settings: { marketing: true },
    });
    formId = created.id;
    const published = await forms.publish(ORG, created.id);
    publishedVersion = published.revision;
  });

  const answers = {
    name: "Ada",
    email: "ada@example.com",
    consent: { granted: true, version: "v1", at: "2026-11-24T12:00:00.000Z" },
  };

  function control(
    overrides: Partial<{ honeypot: string; elapsedMs: number; clientKey: string }> = {},
  ) {
    return {
      honeypot: "",
      elapsedMs: MIN_FILL_MS + 1000,
      clientKey: "client-1",
      ...overrides,
    };
  }

  it("renders the published definition", async () => {
    const result = await service.render(ORG, "spring-intake");
    expect(result.closed).toBe(false);
    if (result.closed) return;
    expect(result.form.version).toBe(publishedVersion);
    expect(result.form.definition.fields).toHaveLength(3);
  });

  it("does not render an unknown or unpublished form", async () => {
    await expect(service.render(ORG, "nope")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("stores a valid submission with consent and retention", async () => {
    const result = await service.submit(
      ORG,
      { formId, formVersion: publishedVersion, answers, control: control() },
      { idempotencyKey: "k1" },
    );
    expect(result.status).toBe("submitted");
    const row = repo.rows[0];
    expect(row?.data.email).toBe("ada@example.com");
    expect(row?.consentVersion).toBe("v1");
    expect(row?.consentAt).toBeInstanceOf(Date);
    expect(row?.retentionUntil).toBeInstanceOf(Date);
    expect((row?.retentionUntil?.getTime() ?? 0) - Date.now()).toBeGreaterThan(300 * 86_400_000);
  });

  it("rejects an unknown field and a missing required field", async () => {
    await expect(
      service.submit(
        ORG,
        {
          formId,
          formVersion: publishedVersion,
          answers: { ...answers, isAdmin: true },
          control: control(),
        },
        { idempotencyKey: "k2" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      service.submit(
        ORG,
        {
          formId,
          formVersion: publishedVersion,
          answers: { email: "a@b.co", consent: answers.consent },
          control: control(),
        },
        { idempotencyKey: "k3" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("stores a honeypot hit as spam but answers with the same success shape", async () => {
    const result = await service.submit(
      ORG,
      {
        formId,
        formVersion: publishedVersion,
        answers,
        control: control({ honeypot: "bot", clientKey: "spam-1" }),
      },
      { idempotencyKey: "k4" },
    );
    // The row is spam; the response is what a real respondent gets. A bot that reads status:"spam" off the wire
    // tunes against the stack, which is the one thing the RFC forbids (§4).
    expect(result.status).toBe("submitted");
    expect(result.ending).toBeNull();
    expect(repo.rows[0]?.status).toBe("spam");
    expect(repo.rows[0]?.meta).toMatchObject({ spamReason: "honeypot" });
  });

  it("stores an impossibly fast submit as spam, invisibly", async () => {
    const result = await service.submit(
      ORG,
      {
        formId,
        formVersion: publishedVersion,
        answers,
        control: control({ elapsedMs: 50, clientKey: "spam-2" }),
      },
      { idempotencyKey: "k5" },
    );
    expect(result.status).toBe("submitted");
    expect(repo.rows[0]?.status).toBe("spam");
  });

  it("is idempotent for the same client key", async () => {
    const first = await service.submit(
      ORG,
      { formId, formVersion: publishedVersion, answers, control: control({ clientKey: "same" }) },
      { idempotencyKey: "k6" },
    );
    const second = await service.submit(
      ORG,
      { formId, formVersion: publishedVersion, answers, control: control({ clientKey: "same" }) },
      { idempotencyKey: "k6" },
    );
    expect(second.submissionId).toBe(first.submissionId);
    expect(repo.rows).toHaveLength(1);
  });

  it("validates against the pinned revision after the form changes", async () => {
    // v1 asks name + email + consent. v2 drops `name` and adds `phone`.
    await forms.update(ORG, formId, {
      fields: [
        { key: "email", type: "email", label: "Email", required: true },
        { key: "phone", type: "phone", label: "Phone" },
        {
          key: "consent",
          type: "consent",
          label: "Email me",
          consent: { purpose: "marketing", version: "v1" },
        },
      ],
    });
    const v2 = await forms.publish(ORG, formId);
    expect(v2.revision).toBe(2);

    // A client still on v1 sends `name`; that is honest and must be accepted.
    const atV1 = await service.submit(
      ORG,
      { formId, formVersion: publishedVersion, answers, control: control({ clientKey: "v1" }) },
      { idempotencyKey: "k7" },
    );
    expect(atV1.status).toBe("submitted");

    // A v2 client that sends `name` is answering a question that no longer exists.
    await expect(
      service.submit(
        ORG,
        { formId, formVersion: v2.revision, answers, control: control({ clientKey: "v2" }) },
        { idempotencyKey: "k8" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects a revision it cannot verify", async () => {
    await expect(
      service.submit(
        ORG,
        { formId, formVersion: 99, answers, control: control({ clientKey: "unknown-v" }) },
        { idempotencyKey: "k9" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("rate limits per tenant", async () => {
    let n = 0;
    const limited = createFormSubmissionsService({
      forms,
      submissions: repo,
      counter: {
        async increment() {
          n += 1;
          return n;
        },
      },
      limits: { tenantPerWindow: 2, windowMs: 1000 },
    });
    const send = (clientKey: string) =>
      limited.submit(
        ORG,
        { formId, formVersion: publishedVersion, answers, control: control({ clientKey }) },
        { idempotencyKey: clientKey },
      );
    await send("r1");
    await send("r2");
    await expect(send("r3")).rejects.toBeInstanceOf(ValidationError);
  });

  it("fails open when the rate counter throws", async () => {
    const flaky = createFormSubmissionsService({
      forms,
      submissions: repo,
      counter: {
        async increment() {
          throw new Error("redis down");
        },
      },
    });
    await expect(
      flaky.submit(
        ORG,
        { formId, formVersion: publishedVersion, answers, control: control({ clientKey: "ok" }) },
        { idempotencyKey: "ok" },
      ),
    ).resolves.toMatchObject({ status: "submitted" });
  });

  it("pages submissions with a keyset cursor", async () => {
    for (let index = 0; index < 3; index += 1) {
      await service.submit(
        ORG,
        {
          formId,
          formVersion: publishedVersion,
          answers,
          control: control({ clientKey: `page-${index}` }),
        },
        { idempotencyKey: `page-${index}` },
      );
    }
    const page = await service.list(ORG, { formId }, { limit: 2, position: null });
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBeTruthy();
  });

  it("pages size 1 across equal timestamps without skipping or repeating a row", async () => {
    const tied = new Date("2026-12-01T10:00:00.000Z");
    for (let index = 0; index < 4; index += 1) {
      await service.submit(
        ORG,
        {
          formId,
          formVersion: publishedVersion,
          answers,
          control: control({ clientKey: `tie-${index}` }),
        },
        { idempotencyKey: `tie-${index}` },
      );
    }
    for (const row of repo.rows) row.createdAt = new Date(tied);
    const filter = { formId };
    const fingerprint = formSubmissionListFingerprint(filter);
    const seen: string[] = [];
    let position: SubmissionCursorPosition | null = null;
    for (let guard = 0; guard < 6; guard += 1) {
      const page = await service.list(ORG, filter, { limit: 1, position });
      expect(page.items.length).toBeLessThanOrEqual(1);
      seen.push(...page.items.map((row) => row.id));
      if (page.nextCursor === null) break;
      position = cursorCodec.decode<SubmissionCursorPosition>(page.nextCursor, {
        kind: FORM_SUBMISSION_LIST_CURSOR_KIND,
        fingerprint,
      });
    }
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
  });

  it("exports CSV with field labels as headers and quoted cells", async () => {
    await service.submit(
      ORG,
      {
        formId,
        formVersion: publishedVersion,
        answers: { ...answers, name: 'Ada, "the first"' },
        control: control({ clientKey: "csv-1" }),
      },
      { idempotencyKey: "csv-1" },
    );
    const { csv, truncated } = await service.exportCsv(ORG, formId);
    expect(truncated).toBe(false);
    // A UTF-8 BOM so Excel decodes accents, and every cell quoted (RFC-REPORTS-001 §6).
    expect(csv.startsWith("\uFEFF")).toBe(true);
    const [header, first] = csv.replace(/^\uFEFF/, "").split("\r\n");
    // The header names the outcome a row reached, and `form_version` is **appended** — an export is a file other
    // tools key on by position, so a new column may never shift the ones that already existed.
    expect(header).toBe(
      '"id","created_at","status","Name","Email","Email me","Ending","form_version"',
    );
    expect(first).toContain('"Ada, ""the first"""');
    expect(first).toContain("granted");
  });

  it("escapes a cell that would be evaluated as a formula", async () => {
    await service.submit(
      ORG,
      {
        formId,
        formVersion: publishedVersion,
        answers: { ...answers, name: "=SUM(1,1)" },
        control: control({ clientKey: "csv-formula" }),
      },
      { idempotencyKey: "csv-formula" },
    );

    const { csv } = await service.exportCsv(ORG, formId);
    // The tab lives inside the quotes: Excel treats the cell as text; the apostrophe trick does not survive.
    expect(csv).toContain('"\t=SUM(1,1)"');
  });

  it("reports truncation only past the cap, never at exactly the cap", async () => {
    // Distinct addresses: the second row would otherwise trip duplicate suppression and be stored as spam, and the
    // default export is completed responses — which is the rule the next test pins.
    for (const [index, key] of ["csv-trunc-1", "csv-trunc-2"].entries()) {
      await service.submit(
        ORG,
        {
          formId,
          formVersion: publishedVersion,
          answers: { ...answers, email: `cap-${index}@example.com` },
          control: control({ clientKey: key }),
        },
        { idempotencyKey: key },
      );
    }

    const atCap = await service.exportCsv(ORG, formId, { limit: 2 });
    expect(atCap.truncated).toBe(false);
    expect(atCap.rowCount).toBe(2);
    expect(atCap.cap).toBe(2);

    const overCap = await service.exportCsv(ORG, formId, { limit: 1 });
    expect(overCap.truncated).toBe(true);
    expect(overCap.rowCount).toBe(1);
  });

  it("deletes permanently and hides from the list", async () => {
    const created = await service.submit(
      ORG,
      { formId, formVersion: publishedVersion, answers, control: control({ clientKey: "del-1" }) },
      { idempotencyKey: "del-1" },
    );
    // `remove` is the delete: the row is gone, not a tombstone (that is what archive is).
    const removed = await service.remove(ORG, created.submissionId);
    expect(removed?.id).toBe(created.submissionId);
    expect(await service.get(ORG, created.submissionId)).toBeNull();
    const page = await service.list(ORG, { formId }, { limit: 50, position: null });
    expect(page.items).toHaveLength(0);
  });
});
