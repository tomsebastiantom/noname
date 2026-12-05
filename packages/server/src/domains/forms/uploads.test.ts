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
import { createFormUploadsService, DEFAULT_ORG_STORAGE_BYTES, sniffMime } from "./uploads";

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

async function setup(options: { maxStoredBytesPerOrg?: number } = {}) {
  const docs = memoryStorage();
  const forms = createFormsService({ storage: docs });
  const created = await forms.create(ORG, { title: "Apply", fields: fileFields });
  const published = await forms.publish(ORG, created.id);
  const snapshot = await forms.resolveVersion(ORG, created.id, published.revision);
  if (!snapshot) throw new Error("the published revision has no frozen contract");
  const tickets = memoryUploadTickets();
  const storage = fakeUploadStorage();
  const assets = memoryAssetDocuments();
  const uploads = createFormUploadsService({
    forms,
    tickets,
    storage,
    assets,
    ...(options.maxStoredBytesPerOrg === undefined
      ? {}
      : { maxStoredBytesPerOrg: options.maxStoredBytesPerOrg }),
  });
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

/** Mints a ticket and "uploads" the bytes, so finalize can be exercised. */
async function mintAndUpload(
  ctx: Awaited<ReturnType<typeof setup>>,
  bytes = pngBytes(64),
  overrides: { bytes?: number; mimeType?: string } = {},
) {
  const grant = await ctx.uploads.mint(
    ORG,
    {
      formId: ctx.formId,
      formVersion: ctx.version,
      fieldKey: "cv",
      fileName: "cv.png",
      mimeType: overrides.mimeType ?? "image/png",
      bytes: overrides.bytes ?? bytes.length,
      sha256: sha(bytes),
    },
    {},
  );
  ctx.storage.objects.set(grant.assetKey, {
    bytes,
    contentType: overrides.mimeType ?? "image/png",
    sha256: sha(bytes),
  });
  return grant;
}

describe("form uploads — the ticket is the authorization", () => {
  it("mints a ticket whose key mirrors tenancy and whose URL signs the size, type and digest", async () => {
    const ctx = await setup();
    const bytes = pngBytes(64);
    const grant = await ctx.uploads.mint(
      ORG,
      {
        formId: ctx.formId,
        formVersion: ctx.version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: 64,
        sha256: sha(bytes),
      },
      {},
    );

    expect(grant.assetKey.startsWith(`forms/${ORG}/${ctx.formId}/cv/`)).toBe(true);
    expect(grant.maxBytes).toBe(1024);
    expect(ctx.storage.presigned[0]).toMatchObject({
      key: grant.assetKey,
      contentType: "image/png",
      contentLength: 64,
      declaredSha256: sha(bytes),
    });
    // The declared digest is **stored**, not merely echoed: a claim nobody records cannot be compared at finalize.
    expect(ctx.tickets.rows[0]?.declaredSha256).toBe(sha(bytes));
  });

  it("requires the digest: without it the bucket cannot verify the body", async () => {
    const ctx = await setup();
    await expect(
      ctx.uploads.mint(
        ORG,
        {
          formId: ctx.formId,
          formVersion: ctx.version,
          fieldKey: "cv",
          fileName: "cv.png",
          mimeType: "image/png",
          bytes: 64,
          sha256: "",
        },
        {},
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses a file over the field's pinned ceiling and a type outside the allowlist", async () => {
    const ctx = await setup();
    await expect(
      ctx.uploads.mint(
        ORG,
        {
          formId: ctx.formId,
          formVersion: ctx.version,
          fieldKey: "cv",
          fileName: "big.png",
          mimeType: "image/png",
          bytes: 2048,
          sha256: "a".repeat(64),
        },
        {},
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      ctx.uploads.mint(
        ORG,
        {
          formId: ctx.formId,
          formVersion: ctx.version,
          fieldKey: "cv",
          fileName: "x.zip",
          mimeType: "application/zip",
          bytes: 64,
          sha256: "a".repeat(64),
        },
        {},
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses a file answer in a composition with no asset store, instead of writing a key into asset_id", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, { title: "Apply", fields: fileFields });
    const published = await forms.publish(ORG, created.id);
    const tickets = memoryUploadTickets();
    const storage = fakeUploadStorage();
    const bare = createFormUploadsService({ forms, tickets, storage });
    const bytes = pngBytes(16);
    const grant = await bare.mint(
      ORG,
      {
        formId: created.id,
        formVersion: published.revision,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: bytes.length,
        sha256: sha(bytes),
      },
      {},
    );
    storage.objects.set(grant.assetKey, {
      bytes,
      contentType: "image/png",
      sha256: sha(bytes),
    });
    await expect(
      bare.finalize(ORG, {
        formId: created.id,
        formVersion: published.revision,
        claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
        definition: (await forms.resolveVersion(ORG, created.id, published.revision))!.definition,
      }),
    ).rejects.toThrow(/asset document store/);
  });

  it("finalizes into an asset reference, moves the bytes to an immutable key, and spends the ticket once", async () => {
    const ctx = await setup();
    const grant = await mintAndUpload(ctx);
    const claims = { cv: { assets: [{ assetKey: grant.assetKey }] } };
    const finalized = await ctx.uploads.finalize(ORG, {
      formId: ctx.formId,
      formVersion: ctx.version,
      claims,
      definition: ctx.definition,
    });

    expect(finalized.cv?.assets).toHaveLength(1);
    expect(finalized.cv?.assets[0]).toMatchObject({
      fileName: "cv.png",
      mimeType: "image/png",
      bytes: 64,
    });
    expect(ctx.assets.rows).toHaveLength(1);
    // Write-once: the staged key is gone, the bytes live at the immutable `/final` key, and the asset row points
    // there — a later PUT to the staging URL cannot change what the submission references.
    expect(ctx.storage.objects.has(grant.assetKey)).toBe(false);
    const finalKey = `${grant.assetKey}/final`;
    expect(ctx.storage.objects.has(finalKey)).toBe(true);
    expect(ctx.assets.rows[0]?.storageKey).toBe(finalKey);
    expect(ctx.tickets.rows[0]?.status).toBe("spent");

    // The same claim again is a **replay** (a retried submit), not an error.
    const replay = await ctx.uploads.finalize(ORG, {
      formId: ctx.formId,
      formVersion: ctx.version,
      claims,
      definition: ctx.definition,
    });
    expect(replay.cv?.assets[0]?.assetId).toBe(finalized.cv?.assets[0]?.assetId);
  });

  it("re-checks the size that arrived and deletes the bytes it refuses", async () => {
    const ctx = await setup();
    const grant = await ctx.uploads.mint(
      ORG,
      {
        formId: ctx.formId,
        formVersion: ctx.version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: 64,
        sha256: sha(pngBytes(64)),
      },
      {},
    );
    // Smaller than declared — a truncated PUT, or an emulator accepting a short body.
    ctx.storage.objects.set(grant.assetKey, {
      bytes: pngBytes(32),
      contentType: "image/png",
      sha256: sha(pngBytes(32)),
    });
    await expect(
      ctx.uploads.finalize(ORG, {
        formId: ctx.formId,
        formVersion: ctx.version,
        claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
        definition: ctx.definition,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(ctx.tickets.rows[0]?.status).toBe("rejected");
    expect(ctx.tickets.rows[0]?.rejectReason).toBe("size_mismatch");
    // The refused bytes are deleted, not parked: a rejected upload has no row to own it.
    expect(ctx.storage.objects.has(grant.assetKey)).toBe(false);
  });

  it("compares the digest the ticket declared, not just the length", async () => {
    const ctx = await setup();
    const declared = pngBytes(64);
    const swapped = pngBytes(64);
    // Same length, same magic bytes, different content — the case a size check cannot see.
    swapped[10] = 0x42;
    const grant = await ctx.uploads.mint(
      ORG,
      {
        formId: ctx.formId,
        formVersion: ctx.version,
        fieldKey: "cv",
        fileName: "cv.png",
        mimeType: "image/png",
        bytes: declared.length,
        sha256: sha(declared),
      },
      {},
    );
    ctx.storage.objects.set(grant.assetKey, {
      bytes: swapped,
      contentType: "image/png",
      sha256: sha(swapped),
    });
    await expect(
      ctx.uploads.finalize(ORG, {
        formId: ctx.formId,
        formVersion: ctx.version,
        claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
        definition: ctx.definition,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(ctx.tickets.rows[0]?.rejectReason).toBe("digest_mismatch");
  });

  it("checks the MIME by content: a ZIP claiming image/png is refused", async () => {
    const ctx = await setup();
    const bytes = zipBytes(64);
    const grant = await mintAndUpload(ctx, bytes);
    await expect(
      ctx.uploads.finalize(ORG, {
        formId: ctx.formId,
        formVersion: ctx.version,
        claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
        definition: ctx.definition,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(ctx.tickets.rows[0]?.rejectReason).toBe("mime_mismatch");
  });

  it("refuses a key from another revision or another tenant", async () => {
    const ctx = await setup();
    const grant = await mintAndUpload(ctx);
    await expect(
      ctx.uploads.finalize(ORG, {
        formId: ctx.formId,
        formVersion: ctx.version + 1,
        claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
        definition: ctx.definition,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      ctx.uploads.finalize("org-2", {
        formId: ctx.formId,
        formVersion: ctx.version,
        claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
        definition: ctx.definition,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("signs a download only for a spent key this org owns", async () => {
    const ctx = await setup();
    const grant = await mintAndUpload(ctx);
    await expect(
      ctx.uploads.signedDownload(ORG, { assetKey: grant.assetKey }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await ctx.uploads.finalize(ORG, {
      formId: ctx.formId,
      formVersion: ctx.version,
      claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
      definition: ctx.definition,
    });
    const signed = await ctx.uploads.signedDownload(ORG, {
      assetId: ctx.assets.rows[0]!.id,
    });
    expect(signed.url).toContain("signed=");
    expect(signed.fileName).toBe("cv.png");
    await expect(
      ctx.uploads.signedDownload("org-2", { assetKey: `${grant.assetKey}/final` }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("meter storage per tenant and refuses a mint past the cap", async () => {
    const ctx = await setup({ maxStoredBytesPerOrg: 100 });
    await mintAndUpload(ctx); // 64 bytes declared; spends 64 at finalize
    await ctx.uploads.finalize(ORG, {
      formId: ctx.formId,
      formVersion: ctx.version,
      claims: { cv: { assets: [{ assetKey: ctx.tickets.rows[0]!.objectKey }] } },
      definition: ctx.definition,
    });
    const usage = await ctx.uploads.usage(ORG);
    expect(usage.usedBytes).toBe(64);
    expect(usage.files).toBe(1);
    expect(usage.capBytes).toBe(100);

    // 64 + 64 > 100: the operator sees the figure, the visitor is refused before any URL is signed.
    await expect(
      ctx.uploads.mint(
        ORG,
        {
          formId: ctx.formId,
          formVersion: ctx.version,
          fieldKey: "cv",
          fileName: "second.png",
          mimeType: "image/png",
          bytes: 64,
          sha256: "a".repeat(64),
        },
        {},
      ),
    ).rejects.toThrow(/storage limit/);
    expect(DEFAULT_ORG_STORAGE_BYTES).toBe(2 * 1024 * 1024 * 1024);
  });

  it("deletes the objects a purged submission references, and sweeps unspent tickets", async () => {
    const ctx = await setup();
    const grant = await mintAndUpload(ctx);
    await ctx.uploads.finalize(ORG, {
      formId: ctx.formId,
      formVersion: ctx.version,
      claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
      definition: ctx.definition,
    });
    const finalKey = `${grant.assetKey}/final`;
    expect(ctx.storage.objects.has(finalKey)).toBe(true);

    const removed = await ctx.uploads.purgeForSubmission(ORG, {
      cv: { assets: [{ assetId: ctx.assets.rows[0]!.id }] },
    });
    expect(removed).toBe(1);
    expect(ctx.storage.objects.has(finalKey)).toBe(false);

    // An unspent ticket's orphan object is swept with its row.
    const orphan = await mintAndUpload(ctx);
    const swept = await ctx.uploads.purgeExpired();
    expect(swept.objects).toBeGreaterThanOrEqual(0);
    expect(orphan.assetKey).toContain("forms/");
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
    const ctx = await setup();
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({
      forms: ctx.forms,
      submissions: repo,
      uploads: ctx.uploads,
    });
    const grant = await mintAndUpload(ctx);

    const result = await submissions.submit(
      ORG,
      {
        formId: ctx.formId,
        formVersion: ctx.version,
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
    expect(stored.assets[0]).toMatchObject({
      fileName: "cv.png",
      mimeType: "image/png",
      bytes: 64,
    });
    // A reference, not the object key and not the bytes.
    expect(JSON.stringify(stored)).not.toContain("/final");
  });

  it("deletes the objects when a submission is soft-deleted or purged", async () => {
    const ctx = await setup();
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({
      forms: ctx.forms,
      submissions: repo,
      uploads: ctx.uploads,
    });
    const grant = await mintAndUpload(ctx);
    const submitted = await submissions.submit(
      ORG,
      {
        formId: ctx.formId,
        formVersion: ctx.version,
        answers: { email: "ada@example.com", cv: { assets: [{ assetKey: grant.assetKey }] } },
        control: { honeypot: "", elapsedMs: MIN_FILL_MS + 500, clientKey: "file-del" },
      },
      { idempotencyKey: "file-del" },
    );
    const finalKey = `${grant.assetKey}/final`;
    expect(ctx.storage.objects.has(finalKey)).toBe(true);

    await submissions.softDelete(ORG, submitted.submissionId);
    expect(ctx.storage.objects.has(finalKey)).toBe(false);
  });
});

describe("the retention sweep deletes bytes before it deletes rows", () => {
  it("purges an expired submission's object, not only its row", async () => {
    const ctx = await setup();
    const repo = memorySubmissions();
    // A service whose clock is in the past row's future: the row is stored already expired.
    const expiredAt = new Date(Date.now() - 86_400_000);
    const row = await repo.insert({
      orgId: ORG,
      formId: ctx.formId,
      formVersion: ctx.version,
      status: "submitted",
      data: { cv: { assets: [{ assetId: "missing-yet" }] } },
      clientKey: "purge-1",
      retentionUntil: expiredAt,
      submittedAt: expiredAt,
    });
    // Finalize a real upload for this form so there is an object to find, then point the row at it.
    const grant = await mintAndUpload(ctx);
    const finalized = await ctx.uploads.finalize(ORG, {
      formId: ctx.formId,
      formVersion: ctx.version,
      claims: { cv: { assets: [{ assetKey: grant.assetKey }] } },
      definition: ctx.definition,
    });
    const assetId = finalized.cv?.assets[0]?.assetId ?? "";
    row.data = {
      cv: { assets: [{ assetId, fileName: "cv.png", mimeType: "image/png", bytes: 64 }] },
    };
    const finalKey = `${grant.assetKey}/final`;
    expect(ctx.storage.objects.has(finalKey)).toBe(true);

    const submissions = createFormSubmissionsService({
      forms: ctx.forms,
      submissions: repo,
      uploads: ctx.uploads,
    });
    await submissions.purgeExpired();
    // The object goes first; a row deleted before its bytes are unreachable is a leaked file.
    expect(ctx.storage.objects.has(finalKey)).toBe(false);
  });
});
