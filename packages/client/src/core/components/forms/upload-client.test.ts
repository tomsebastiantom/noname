import { describe, expect, it, vi } from "vitest";
import {
  checkUploadFile,
  formatBytes,
  sha256Hex,
  type UploadFileLike,
  type UploadTicketGrantLike,
  uploadFile,
} from "../../uploads/upload-client";

const policy = { maxBytes: 1024, allowedMimes: ["image/png", "application/pdf"] };

function file(overrides: Partial<UploadFileLike> = {}): UploadFileLike {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  return {
    name: "cv.png",
    size: bytes.length,
    type: "image/png",
    arrayBuffer: async () => bytes.buffer,
    ...overrides,
  };
}

function transport(
  overrides: {
    ticket?: (input: unknown) => Promise<UploadTicketGrantLike>;
    put?: (
      url: string,
      headers: Record<string, string>,
    ) => Promise<{ ok: boolean; status?: number }>;
    digest?: boolean;
  } = {},
) {
  const puts: Array<{ url: string; headers: Record<string, string> }> = [];
  const tickets: unknown[] = [];
  return {
    puts,
    tickets,
    requestTicket: async (input: unknown) => {
      tickets.push(input);
      if (overrides.ticket) return overrides.ticket(input);
      return {
        uploadUrl: "https://r2.test/forms/org/form/cv/t1",
        assetKey: "forms/org/form/cv/t1",
        expiresAt: "2026-12-05T12:05:00Z",
        maxBytes: 1024,
        allowedMimes: policy.allowedMimes,
      };
    },
    put: async (url: string, headers: Record<string, string>) => {
      puts.push({ url, headers });
      if (overrides.put) return overrides.put(url, headers);
      return { ok: true, status: 200 };
    },
    subtle:
      overrides.digest === false
        ? null
        : {
            digest: async () => {
              const buffer = new ArrayBuffer(32);
              new Uint8Array(buffer).fill(7);
              return buffer;
            },
          },
  };
}

describe("upload-client", () => {
  it("refuses an oversized or disallowed file before asking for a ticket", async () => {
    const t = transport();
    const tooBig = await uploadFile(
      { file: file({ size: 4096 }), formId: "f", formVersion: 1, fieldKey: "cv", policy },
      t,
    );
    expect(tooBig).toMatchObject({ ok: false, failure: { code: "too_large" } });
    const wrongType = await uploadFile(
      {
        file: file({ type: "application/zip" }),
        formId: "f",
        formVersion: 1,
        fieldKey: "cv",
        policy,
      },
      t,
    );
    expect(wrongType).toMatchObject({ ok: false, failure: { code: "type_not_allowed" } });
    expect(t.tickets).toHaveLength(0);
  });

  it("asks for a ticket with the digest, PUTs with the signed headers, and returns the key", async () => {
    const t = transport();
    const result = await uploadFile(
      { file: file(), formId: "f", formVersion: 2, fieldKey: "cv", policy },
      t,
    );
    expect(result).toEqual({ ok: true, assetKey: "forms/org/form/cv/t1" });
    expect(t.tickets[0]).toMatchObject({
      formId: "f",
      formVersion: 2,
      fieldKey: "cv",
      mimeType: "image/png",
      bytes: 7,
      sha256: "07".repeat(32),
    });
    // Both headers are signed into the URL by the server: without them the bucket rejects the PUT.
    expect(t.puts[0]?.headers).toMatchObject({
      "Content-Type": "image/png",
      "x-amz-meta-sha256": "07".repeat(32),
      // The bucket verifies this against the body it receives, so a same-length swap is refused before we see it.
      "x-amz-checksum-sha256": Buffer.from("07".repeat(32), "hex").toString("base64"),
    });
  });

  it("refuses rather than uploading without a digest the server could not verify", async () => {
    const t = transport({ digest: false });
    const result = await uploadFile(
      { file: file(), formId: "f", formVersion: 1, fieldKey: "cv", policy },
      t,
    );
    expect(result).toMatchObject({ ok: false, failure: { code: "hash_unavailable" } });
    expect(t.tickets).toHaveLength(0);
  });

  it("reports a refused ticket and a failed PUT without throwing", async () => {
    const refused = await uploadFile(
      { file: file(), formId: "f", formVersion: 1, fieldKey: "cv", policy },
      transport({
        ticket: async () => {
          throw new Error("too many uploads");
        },
      }),
    );
    expect(refused).toMatchObject({
      ok: false,
      failure: { code: "ticket_refused", cause: "too many uploads" },
    });

    const putFailed = await uploadFile(
      { file: file(), formId: "f", formVersion: 1, fieldKey: "cv", policy },
      transport({ put: async () => ({ ok: false, status: 403 }) }),
    );
    expect(putFailed).toMatchObject({ ok: false, failure: { code: "put_failed" } });
  });

  it("checks and formats the policy the way the field renders it", () => {
    expect(checkUploadFile(file(), policy)).toBeNull();
    expect(formatBytes(1024 * 1024 * 3)).toBe("3 MB");
    expect(formatBytes(2048)).toBe("2 KB");
  });

  it("computes a real sha256 when WebCrypto is available", async () => {
    const digest = vi.fn(async () => new Uint8Array(32).fill(1).buffer);
    const hex = await sha256Hex(file(), { digest } as unknown as Pick<SubtleCrypto, "digest">);
    expect(hex).toBe("01".repeat(32));
    expect(digest).toHaveBeenCalledOnce();
  });
});
