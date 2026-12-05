import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";
import {
  fakeUploadStorage,
  memoryAssetDocuments,
  memoryUploadTickets,
  pngBytes,
  zipBytes,
} from "./test-uploads";
import { createFormUploadsService, sniffMime } from "./uploads";

const ORG = "org-1";

const fileFields = [
  { key: "email", type: "email" as const, label: "Email", required: true },
  {
    key: "cv",
    type: "file" as const,
    label: "Your CV",
    required: true,
    file: { maxBytes: 1024, allowedMimes: ["image/png", "application/pdf"] },
  },
];

async function setup() {
  const docs = memoryStorage();
  const forms = createFormsService({ storage: docs });
  const created = await forms.create(ORG, { title: "Apply", fields: fileFields });
  const published = await forms.publish(ORG, created.id);
  const snapshot = await forms.resolveVersion(ORG, created.id, published.revision);
  if (!snapshot) throw new Error("the published revision has no frozen contract");
  const tickets = memoryUploadTickets();
  const storage = fakeUploadStorage();
  const assets = memoryAssetDocuments();
  const uploads = createFormUploadsService({ forms, tickets, storage, assets });
  return {
    forms,
    formId: created.id,
    version: published.revision,
    definition: snapshot.definition,
    tickets,
    storage,
    assets,
    uploads,
  };
}

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

describe("form uploads — the ticket is the authorization", () => {
  it("mints a ticket whose key mirrors tenancy and whose URL is signed for that key", async () => {
    const { uploads, formId, version, storage, tickets } = await setup();
    const bytes = pngBytes(64);
    const grant = await uploads.mint(
      ORG,
      {
        formId,
        formVersion: version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: 64,
        sha256: sha(bytes),
      },
      {},
    );

    expect(grant.assetKey.startsWith(`forms/${ORG}/${formId}/cv/`)).toBe(true);
    expect(grant.maxBytes).toBe(1024);
    expect(grant.allowedMimes).toEqual(["image/png", "application/pdf"]);
    // The PUT was signed for exactly the key the browser must write, with the declared length and digest.
    expect(storage.presigned[0]).toMatchObject({
      key: grant.assetKey,
      contentType: "image/png",
      contentLength: 64,
      declaredSha256: sha(bytes),
    });
    expect(tickets.rows[0]?.status).toBe("pending");
  });

  it("refuses a file over the field's pinned ceiling and a type outside the allowlist", async () => {
    const { uploads, formId, version } = await setup();
    await expect(
      uploads.mint(
        ORG,
        {
          formId,
          formVersion: version,
          fieldKey: "cv",
          fileName: "big.png",
          mimeType: "image/png",
          bytes: 2048,
        },
        {},
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      uploads.mint(
        ORG,
        {
          formId,
          formVersion: version,
          fieldKey: "cv",
          fileName: "x.zip",
          mimeType: "application/zip",
          bytes: 64,
        },
        {},
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses a ticket for a field that is not a file field", async () => {
    const { uploads, formId, version } = await setup();
    await expect(
      uploads.mint(
        ORG,
        {
          formId,
          formVersion: version,
          fieldKey: "email",
          fileName: "a.png",
          mimeType: "image/png",
          bytes: 8,
        },
        {},
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("finalizes the claimed key into an asset reference and spends the ticket once", async () => {
    const { uploads, formId, version, definition, storage, tickets, assets } = await setup();
    const bytes = pngBytes(64);
    const grant = await uploads.mint(
      ORG,
      {
        formId,
        formVersion: version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: bytes.length,
      },
      {},
    );
    storage.objects.set(grant.assetKey, { bytes, contentType: "image/png", sha256: sha(bytes) });

    const claims = { cv: { assets: [{ assetKey: grant.assetKey }] } };
    const finalized = await uploads.finalize(ORG, {
      formId,
      formVersion: version,
      claims,
      definition,
    });
    expect(finalized.cv?.assets).toHaveLength(1);
    expect(finalized.cv?.assets[0]).toMatchObject({
      fileName: "cv.png",
      mimeType: "image/png",
      bytes: 64,
    });
    expect(assets.rows).toHaveLength(1);
    expect(tickets.rows[0]?.status).toBe("spent");

    // Single use: the same key cannot be finalized again by another submission.
    await expect(
      uploads.finalize(ORG, { formId, formVersion: version, claims, definition }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("re-checks the size that arrived, not the size that was declared", async () => {
    const { uploads, formId, version, definition, storage, tickets } = await setup();
    const grant = await uploads.mint(
      ORG,
      {
        formId,
        formVersion: version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: 64,
      },
      {},
    );
    // The object is smaller than the ticket declared — a truncated PUT, or an emulator accepting a short body.
    storage.objects.set(grant.assetKey, {
      bytes: pngBytes(32),
      contentType: "image/png",
      sha256: sha(pngBytes(32)),
    });
    await expect(
      uploads.finalize(ORG, {
        formId,
        formVersion: version,
        claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
        definition,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(tickets.rows[0]?.status).toBe("rejected");
    expect(tickets.rows[0]?.rejectReason).toBe("size_mismatch");
  });

  it("checks the MIME by content: a ZIP claiming image/png is refused", async () => {
    const { uploads, formId, version, definition, storage, tickets } = await setup();
    const bytes = zipBytes(64);
    const grant = await uploads.mint(
      ORG,
      {
        formId,
        formVersion: version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: bytes.length,
      },
      {},
    );
    storage.objects.set(grant.assetKey, { bytes, contentType: "image/png", sha256: sha(bytes) });
    await expect(
      uploads.finalize(ORG, {
        formId,
        formVersion: version,
        claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
        definition,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(tickets.rows[0]?.rejectReason).toBe("mime_mismatch");
  });

  it("refuses a key that belongs to another tenant", async () => {
    const { uploads, formId, version, definition, storage } = await setup();
    const grant = await uploads.mint(
      ORG,
      {
        formId,
        formVersion: version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: 64,
      },
      {},
    );
    storage.objects.set(grant.assetKey, {
      bytes: pngBytes(64),
      contentType: "image/png",
      sha256: sha(pngBytes(64)),
    });
    // Another tenant cannot even look the ticket up: the org is part of the lookup, not of the host name.
    await expect(
      uploads.finalize("org-2", {
        formId,
        formVersion: version,
        claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
        definition,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("signs a download only for a spent key this org owns", async () => {
    const { uploads, formId, version, definition, storage } = await setup();
    const grant = await uploads.mint(
      ORG,
      {
        formId,
        formVersion: version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: 64,
      },
      {},
    );
    // Still pending: the visitor has not finished the PUT, so there is nothing to download.
    await expect(uploads.signedDownload(ORG, { assetKey: grant.assetKey })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    storage.objects.set(grant.assetKey, {
      bytes: pngBytes(64),
      contentType: "image/png",
      sha256: sha(pngBytes(64)),
    });
    await uploads.finalize(ORG, {
      formId,
      formVersion: version,
      claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
      definition,
    });
    const signed = await uploads.signedDownload(ORG, { assetKey: grant.assetKey });
    expect(signed.url).toContain("signed=");
    expect(signed.fileName).toBe("cv.png");

    // A key outside the caller's org prefix is not signable, even though it exists.
    await expect(
      uploads.signedDownload("org-2", { assetKey: grant.assetKey }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("has a magic-byte table that knows the types it accepts", () => {
    expect(sniffMime(pngBytes(16))).toBe("image/png");
    expect(sniffMime(Buffer.from("%PDF-1.7\n"))).toBe("application/pdf");
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMime(Buffer.from("GIF89a"))).toBe("image/gif");
    expect(sniffMime(zipBytes(8))).toBe("application/zip");
    expect(sniffMime(Buffer.from("hello, plain text"))).toBeNull();
  });
});

describe("the submit choke point stores the reference, never the bytes", () => {
  it("finalizes the claimed ticket and writes an asset reference into the answer", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, { title: "Apply", fields: fileFields });
    const published = await forms.publish(ORG, created.id);
    const tickets = memoryUploadTickets();
    const storage = fakeUploadStorage();
    const assets = memoryAssetDocuments();
    const uploads = createFormUploadsService({ forms, tickets, storage, assets });
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({ forms, submissions: repo, uploads });

    const bytes = pngBytes(64);
    const grant = await uploads.mint(
      ORG,
      {
        formId: created.id,
        formVersion: published.revision,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: bytes.length,
      },
      {},
    );
    storage.objects.set(grant.assetKey, { bytes, contentType: "image/png", sha256: sha(bytes) });

    const result = await submissions.submit(
      ORG,
      {
        formId: created.id,
        formVersion: published.revision,
        answers: {
          email: "ada@example.com",
          cv: { assets: [{ assetKey: grant.assetKey }] },
        },
        control: { honeypot: "", elapsedMs: MIN_FILL_MS + 500, clientKey: "file-1" },
      },
      { idempotencyKey: "file-1" },
    );
    expect(result.status).toBe("submitted");

    const stored = repo.rows[0]?.data.cv as { assets: Array<Record<string, unknown>> };
    expect(stored.assets).toHaveLength(1);
    expect(stored.assets[0]).toMatchObject({
      fileName: "cv.png",
      mimeType: "image/png",
      bytes: 64,
    });
    // The stored answer holds a reference; no byte array and no object key leaked into respondent data.
    expect(JSON.stringify(stored)).not.toContain("A".repeat(20));
    expect(stored.assets[0]?.assetKey).toBeUndefined();
  });

  it("refuses a file answer in a composition with no upload service", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, { title: "Apply", fields: fileFields });
    const published = await forms.publish(ORG, created.id);
    const submissions = createFormSubmissionsService({ forms, submissions: memorySubmissions() });
    await expect(
      submissions.submit(
        ORG,
        {
          formId: created.id,
          formVersion: published.revision,
          answers: { email: "ada@example.com", cv: { assets: [{ assetKey: "k" }] } },
          control: { honeypot: "", elapsedMs: MIN_FILL_MS + 500, clientKey: "file-2" },
        },
        { idempotencyKey: "file-2" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
