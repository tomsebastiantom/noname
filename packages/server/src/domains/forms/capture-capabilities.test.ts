import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { createCapabilityRegistry } from "../capabilities";
import { registerFormCapabilities } from "./capabilities";
import { registerFormCaptureCapabilities } from "./capture-capabilities";
import { createFormConsentService } from "./confirm";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";
import { fakeUploadStorage, memoryAssetDocuments, memoryUploadTickets } from "./test-uploads";
import { createFormUploadsService } from "./uploads";

const ORG = "org-1";

async function harness() {
  const docs = memoryStorage();
  const forms = createFormsService({ storage: docs });
  const created = await forms.create(ORG, {
    title: "Apply",
    fields: [
      { key: "email", type: "email" as const, label: "Email", required: true },
      {
        key: "cv",
        type: "file" as const,
        label: "CV",
        file: { maxBytes: 1024, allowedMimes: ["image/png"] },
      },
    ],
    settings: { partialCapture: { enabled: true } },
  });
  const published = await forms.publish(ORG, created.id);
  const repo = memorySubmissions();
  const uploads = createFormUploadsService({
    forms,
    tickets: memoryUploadTickets(),
    storage: fakeUploadStorage(),
    assets: memoryAssetDocuments(),
  });
  const submissions = createFormSubmissionsService({ forms, submissions: repo, uploads });
  const consent = createFormConsentService({ submissions: repo, forms });
  const registry = createCapabilityRegistry();
  const events: string[] = [];
  registerFormCapabilities(registry, {
    submissions,
    uploads,
    consent,
    emit: (event) => events.push(event),
  });
  return { registry, forms, formId: created.id, version: published.revision, repo, events };
}

const context = {
  orgId: ORG,
  actorId: "user-1",
  requestId: "req-1",
  idempotencyKey: "idem-1",
};

describe("capture capabilities", () => {
  it("registers every capture capability beside the base pair", async () => {
    const { registry } = await harness();
    for (const name of [
      "forms.render",
      "forms.submit",
      "forms.upload.ticket",
      "forms.partial",
      "forms.resume",
      "forms.resume.request",
      "forms.confirm",
      "forms.optout",
      "forms.upload.download",
    ]) {
      expect(registry.definition(name), name).toBeDefined();
    }
  });

  it("marks the upload ticket and the visitor actions public, and the download operator-only", async () => {
    const { registry } = await harness();
    expect(registry.definition("forms.upload.ticket")?.publicAccess).toBe("publishable-key");
    expect(registry.definition("forms.partial")?.publicAccess).toBe("publishable-key");
    expect(registry.definition("forms.resume")?.kind).toBe("query");
    // A visitor never gets a signed URL for a respondent's file.
    const download = registry.definition("forms.upload.download");
    expect(download?.publicAccess).toBeUndefined();
    expect(download?.permission).toBe(PERMISSIONS.CONTENT_DRAFT_WRITE);
  });

  it("mints a ticket through the capability with the org from the context", async () => {
    const { registry, formId, version } = await harness();
    const handler = registry.resolve("forms.upload.ticket");
    if (!handler) throw new Error("missing handler");
    const grant = (await handler(
      {
        formId,
        formVersion: version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: 64,
        sha256: "a".repeat(64),
      },
      { ...context, clientAddress: "203.0.113.9" },
    )) as { assetKey: string };
    expect(grant.assetKey.startsWith(`forms/${ORG}/`)).toBe(true);
  });

  it("refuses an invalid ticket request with the field named", async () => {
    const { registry } = await harness();
    const handler = registry.resolve("forms.upload.ticket");
    if (!handler) throw new Error("missing handler");
    await expect(handler({ formId: "not-a-uuid" }, context)).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("saves a partial through the capability and refuses one for a form that did not opt in", async () => {
    const { registry, formId, version } = await harness();
    const handler = registry.resolve("forms.partial");
    if (!handler) throw new Error("missing handler");
    const saved = (await handler(
      {
        formId,
        formVersion: version,
        answers: { email: "ada@example.com" },
        control: { clientKey: "cap-partial" },
        step: 2,
      },
      context,
    )) as { status: string; lastStep: number };
    expect(saved).toMatchObject({ status: "partial", lastStep: 2 });

    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const plain = await forms.create(ORG, {
      title: "Plain",
      fields: [{ key: "email", type: "email" as const, label: "Email", required: true }],
    });
    const published = await forms.publish(ORG, plain.id);
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({ forms, submissions: repo });
    const registry2 = createCapabilityRegistry();
    registerFormCapabilities(registry2, { submissions, emit: () => {} });
    const handler2 = registry2.resolve("forms.partial");
    if (!handler2) throw new Error("missing handler");
    await expect(
      handler2(
        {
          formId: plain.id,
          formVersion: published.revision,
          answers: { email: "ada@example.com" },
          control: { clientKey: "cap-partial-2" },
        },
        context,
      ),
    ).rejects.toThrow(/off for this form/);
  });

  it("keeps the org boundary on a resume token presented to another tenant", async () => {
    const { registry, formId, version, repo } = await harness();
    const partial = registry.resolve("forms.partial");
    const resume = registry.resolve("forms.resume");
    if (!partial || !resume) throw new Error("missing handler");
    const saved = (await partial(
      {
        formId,
        formVersion: version,
        answers: { email: "ada@example.com" },
        control: { clientKey: "cap-resume" },
        step: 1,
      },
      context,
    )) as { submissionId: string };
    const { signCaptureToken } = await import("./tokens");
    const token = signCaptureToken({
      kind: "resume",
      orgId: ORG,
      formId,
      submissionId: saved.submissionId,
    });
    expect((await resume({ token }, context)) as { lastStep: number }).toMatchObject({
      lastStep: 1,
    });
    await expect(resume({ token }, { ...context, orgId: "org-2" })).rejects.toBeDefined();
    expect(repo.rows).toHaveLength(1);
  });

  it("refuses the capture actions a composition has not wired, instead of accepting them", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({ forms, submissions: repo });
    const registry = createCapabilityRegistry();
    registerFormCaptureCapabilities(registry, { submissions, emit: () => {} });
    const ticket = registry.resolve("forms.upload.ticket");
    const confirm = registry.resolve("forms.confirm");
    if (!ticket || !confirm) throw new Error("missing handler");
    await expect(ticket({}, context)).rejects.toThrow(/cannot accept uploads/);
    await expect(confirm({ token: "x".repeat(20) }, context)).rejects.toThrow(/cannot confirm/);
  });

  it("emits forms.confirmed only on the first confirmation", async () => {
    const { registry, formId, version, repo, events } = await harness();
    void formId;
    void version;
    const row = await repo.insert({
      orgId: ORG,
      formId: "11111111-1111-1111-1111-111111111111",
      formVersion: 1,
      status: "submitted",
      data: { email: "ada@example.com" },
      clientKey: "cap-confirm",
    });
    const { signCaptureToken } = await import("./tokens");
    const token = signCaptureToken({
      kind: "confirm",
      orgId: ORG,
      formId: row.formId,
      submissionId: row.id,
    });
    const confirm = registry.resolve("forms.confirm");
    if (!confirm) throw new Error("missing handler");
    await confirm({ token }, context);
    await confirm({ token }, context);
    expect(events.filter((event) => event === "forms.confirmed")).toHaveLength(1);
    expect(MIN_FILL_MS).toBeGreaterThan(0);
  });
});
