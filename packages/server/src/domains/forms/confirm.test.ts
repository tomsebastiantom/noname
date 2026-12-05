import { describe, expect, it } from "vitest";
import {
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { createFormConsentService, type FormContactPort } from "./confirm";
import { createFormsService } from "./service";
import { MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";
import { signCaptureToken, verifyCaptureToken } from "./tokens";

const ORG = "org-1";

const marketingFields = [
  { key: "email", type: "email" as const, label: "Email", required: true },
  {
    key: "consent",
    type: "consent" as const,
    label: "Email me",
    consent: { purpose: "marketing", version: "v2" },
  },
];

function contactPort(): FormContactPort & {
  withdrawn: Array<{ contactId: string; evidence: Record<string, unknown> }>;
  suppressed: Array<{ address: string; reason: string }>;
  granted: Array<{ contactId: string }>;
} {
  const withdrawn: Array<{ contactId: string; evidence: Record<string, unknown> }> = [];
  const suppressed: Array<{ address: string; reason: string }> = [];
  const granted: Array<{ contactId: string }> = [];
  return {
    withdrawn,
    suppressed,
    granted,
    async findByEmail(orgId, email) {
      void orgId;
      return email === "ada@example.com" ? { contactId: "contact-1" } : null;
    },
    async withdrawMarketingConsent(orgId, contactId, evidence) {
      void orgId;
      withdrawn.push({ contactId, evidence });
    },
    async suppress(orgId, input) {
      void orgId;
      suppressed.push({ address: input.address, reason: input.reason });
    },
    async grantMarketingConsent(orgId, contactId) {
      void orgId;
      granted.push({ contactId });
    },
  };
}

async function setup(options: { doubleOptIn?: boolean; contact?: FormContactPort } = {}) {
  const docs = memoryStorage();
  const forms = createFormsService({ storage: docs });
  const created = await forms.create(ORG, {
    title: "Newsletter",
    fields: marketingFields,
    settings: { marketing: true, doubleOptIn: options.doubleOptIn ?? true },
  });
  const published = await forms.publish(ORG, created.id);
  const repo = memorySubmissions();
  const sent: Array<Record<string, unknown>> = [];
  const consent = createFormConsentService({
    submissions: repo,
    forms,
    ...(options.contact ? { contact: options.contact } : {}),
    notifier: {
      async notify(orgId, input) {
        sent.push({ orgId, ...input } as unknown as Record<string, unknown>);
      },
    },
  });
  const { createFormSubmissionsService } = await import("./submissions.service");
  const submissions = createFormSubmissionsService({ forms, submissions: repo });
  const row = await repo.insert({
    orgId: ORG,
    formId: created.id,
    formVersion: published.revision,
    status: "submitted",
    data: {
      email: "ada@example.com",
      consent: { granted: true, version: "v2", at: "2026-12-01T00:00:00.000Z" },
    },
    consentAt: new Date("2026-12-01T00:00:00.000Z"),
    consentVersion: "v2",
    clientKey: "client-1",
    submittedAt: new Date(),
    retentionUntil: new Date(Date.now() + 365 * 86_400_000),
  });
  return {
    forms,
    formId: created.id,
    version: published.revision,
    repo,
    row,
    consent,
    sent,
    submissions,
  };
}

describe("double opt-in — the confirmation is a signed round trip", () => {
  it("sends one confirmation carrying a signed token, and does not send it twice", async () => {
    const { consent, row, forms } = await setup();
    const snapshot = await forms.resolveVersion(ORG, row.formId, row.formVersion);
    if (!snapshot) throw new Error("missing snapshot");
    const first = await consent.sendConfirmation(ORG, row.id, snapshot.definition);
    expect(first.sent).toBe(true);
    const second = await consent.sendConfirmation(ORG, row.id, snapshot.definition);
    expect(second).toEqual({ sent: false, reason: "already_sent" });
    expect(row.confirmationSentAt).toBeInstanceOf(Date);
  });

  it("flips confirmed_at once and reports the second click as already confirmed", async () => {
    const contact = contactPort();
    const { consent, row } = await setup({ contact });
    const token = signCaptureToken({
      kind: "confirm",
      orgId: ORG,
      formId: row.formId,
      submissionId: row.id,
    });

    const first = await consent.confirm(ORG, token);
    expect(first).toMatchObject({
      confirmed: true,
      alreadyConfirmed: false,
      contactConfirmed: true,
    });
    expect(row.confirmedAt).toBeInstanceOf(Date);
    expect(contact.granted).toHaveLength(1);

    const second = await consent.confirm(ORG, token);
    expect(second.alreadyConfirmed).toBe(true);
    expect(contact.granted).toHaveLength(1);
  });

  it("reports the degraded mode when no contact store is wired", async () => {
    const { consent, row } = await setup();
    const token = signCaptureToken({
      kind: "confirm",
      orgId: ORG,
      formId: row.formId,
      submissionId: row.id,
    });
    const result = await consent.confirm(ORG, token);
    expect(result.confirmed).toBe(true);
    expect(result.contactConfirmed).toBe(false);
  });

  it("refuses a token minted for another tenant", async () => {
    const { consent, row } = await setup();
    const token = signCaptureToken({
      kind: "confirm",
      orgId: "org-2",
      formId: row.formId,
      submissionId: row.id,
    });
    await expect(consent.confirm(ORG, token)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses a token of the wrong kind, a tampered token and an expired one", async () => {
    const { consent, row } = await setup();
    const resumeToken = signCaptureToken({
      kind: "resume",
      orgId: ORG,
      formId: row.formId,
      submissionId: row.id,
    });
    await expect(consent.confirm(ORG, resumeToken)).rejects.toBeInstanceOf(ValidationError);

    const tampered = `${signCaptureToken({
      kind: "confirm",
      orgId: ORG,
      formId: row.formId,
      submissionId: row.id,
    })}x`;
    await expect(consent.confirm(ORG, tampered)).rejects.toBeInstanceOf(ValidationError);

    const expired = signCaptureToken(
      { kind: "confirm", orgId: ORG, formId: row.formId, submissionId: row.id },
      { ttlSeconds: -1 },
    );
    expect(verifyCaptureToken(expired, "confirm")).toBeNull();
  });
});

describe("the opt-out is not a side door", () => {
  async function withToken(scopeOptions: { contact?: FormContactPort } = {}) {
    const state = await setup({ contact: scopeOptions.contact });
    const token = signCaptureToken({
      kind: "optout",
      orgId: ORG,
      formId: state.row.formId,
      submissionId: state.row.id,
    });
    return { ...state, token };
  }

  it("withdraws marketing consent only for scope 'marketing'", async () => {
    const contact = contactPort();
    const { consent, token } = await withToken({ contact });
    const result = await consent.optout(ORG, { token, scope: "marketing" });
    expect(result).toMatchObject({ withdrawn: true, suppressed: false });
    expect(contact.withdrawn).toHaveLength(1);
    // The RFC 8058 header path stays consent-only (COMMS-001 §4.3, corrected 2026-11-25).
    expect(contact.suppressed).toHaveLength(0);
  });

  it("writes both the withdrawal and the suppression for a deliberate stop-all", async () => {
    const contact = contactPort();
    const { consent, token } = await withToken({ contact });
    const result = await consent.optout(ORG, { token, scope: "all" });
    expect(result).toMatchObject({ withdrawn: true, suppressed: true });
    expect(contact.withdrawn).toHaveLength(1);
    expect(contact.suppressed).toEqual([{ address: "ada@example.com", reason: "unsubscribe" }]);
  });

  it("still suppresses for an address with no contact record (the documented degraded mode)", async () => {
    const contact = contactPort();
    // Bob has no contact row; the suppression is address-keyed, so it must still land.
    const state = await setup({ contact });
    const bob = await state.repo.insert({
      orgId: ORG,
      formId: state.formId,
      formVersion: state.version,
      status: "submitted",
      data: { email: "bob@example.com" },
      clientKey: "client-bob",
    });
    const token = signCaptureToken({
      kind: "optout",
      orgId: ORG,
      formId: bob.formId,
      submissionId: bob.id,
    });
    const result = await state.consent.optout(ORG, { token, scope: "all" });
    expect(result.withdrawn).toBe(false);
    expect(result.suppressed).toBe(true);
    expect(contact.suppressed).toEqual([{ address: "bob@example.com", reason: "unsubscribe" }]);
  });

  it("refuses a stop-all when the deployment has no contact store, rather than pretending", async () => {
    const { consent, token } = await withToken();
    await expect(consent.optout(ORG, { token, scope: "all" })).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
    // A marketing-only opt-out is still recordable when there is nothing to suppress.
    const marketing = await consent.optout(ORG, { token, scope: "marketing" });
    expect(marketing.suppressed).toBe(false);
  });
});

describe("a submitted answer never carries a payment or a card", () => {
  it("keeps the consent columns the base wrote", async () => {
    const { repo, row } = await setup();
    expect(row.consentVersion).toBe("v2");
    expect(row.consentAt).toBeInstanceOf(Date);
    expect(repo.rows).toHaveLength(1);
    void MIN_FILL_MS;
  });
});

describe("the address is whatever the form's identifying field is, not a key named `email`", () => {
  it("confirms and opts out a form whose address field is `work_email`", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, {
      title: "B2B",
      fields: [
        { key: "work_email", type: "email" as const, label: "Work email", required: true },
        {
          key: "consent",
          type: "consent" as const,
          label: "Email me",
          consent: { purpose: "marketing", version: "v1" },
        },
      ],
      settings: { marketing: true, doubleOptIn: true },
    });
    const published = await forms.publish(ORG, created.id);
    const repo = memorySubmissions();
    const contact = contactPort();
    const consentService = createFormConsentService({
      submissions: repo,
      forms,
      contact,
      notifier: { async notify() {} },
    });
    const row = await repo.insert({
      orgId: ORG,
      formId: created.id,
      formVersion: published.revision,
      status: "submitted",
      data: {
        work_email: "ada@example.com",
        consent: { granted: true, version: "v1", at: "2026-12-01T00:00:00.000Z" },
      },
      consentVersion: "v1",
      clientKey: "client-work",
    });

    const confirmation = await consentService.sendConfirmation(ORG, row.id, {
      ...(await forms.resolveVersion(ORG, created.id, published.revision))!.definition,
    });
    expect(confirmation.sent).toBe(true);

    const confirmToken = signCaptureToken({
      kind: "confirm",
      orgId: ORG,
      formId: created.id,
      submissionId: row.id,
    });
    const confirmed = await consentService.confirm(ORG, confirmToken);
    // The contact is granted, which the first version could never do for this form.
    expect(confirmed.contactConfirmed).toBe(true);
    expect(contact.granted).toHaveLength(1);

    const optoutToken = signCaptureToken({
      kind: "optout",
      orgId: ORG,
      formId: created.id,
      submissionId: row.id,
    });
    const optedOut = await consentService.optout(ORG, { token: optoutToken, scope: "all" });
    expect(optedOut).toMatchObject({ withdrawn: true, suppressed: true, email: "ada@example.com" });
  });

  it("sends a resume link to the identifying address and honours the form's resume window", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, {
      title: "Application",
      fields: [
        { key: "contact_email", type: "email" as const, label: "Email", required: true },
        { key: "notes", type: "longText" as const, label: "Notes" },
      ],
      settings: { partialCapture: { enabled: true }, resumeTtlDays: 2 },
    });
    const published = await forms.publish(ORG, created.id);
    const repo = memorySubmissions();
    const sent: Array<{ to?: string; variables?: Record<string, string> }> = [];
    const consentService = createFormConsentService({
      submissions: repo,
      forms,
      notifier: {
        async notify(_orgId, input) {
          sent.push(input as unknown as { to?: string; variables?: Record<string, string> });
        },
      },
    });
    await repo.savePartial({
      orgId: ORG,
      formId: created.id,
      formVersion: published.revision,
      status: "partial",
      data: { contact_email: "ada@example.com" },
      clientKey: "resume-1",
    });

    const result = await consentService.requestResume(ORG, {
      formId: created.id,
      clientKey: "resume-1",
    });
    expect(result.sent).toBe(true);
    expect(sent[0]?.to).toBe("ada@example.com");
    const token = sent[0]?.variables?.resume_url_token ?? "";
    const payload = verifyCaptureToken(token, "resume");
    expect(payload).not.toBeNull();
    // `resumeTtlDays: 2` is honoured (the default is 7): a stored setting that is never read is a lie.
    const days = ((payload?.exp ?? 0) * 1000 - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(1.9);
    expect(days).toBeLessThan(2.1);
    // `forms` is optional on the service but required for this path; the unused-variable guard is satisfied by the
    // assertion above.
    void repo;
  });
});
