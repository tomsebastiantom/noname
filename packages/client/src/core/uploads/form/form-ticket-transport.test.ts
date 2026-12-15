import { afterEach, describe, expect, it, vi } from "vitest";
import { formUploadTicketStatePath } from "../../forms-state";
import type { UploadTicketAsk, UploadTicketGrantLike } from "../upload-contract";
import { createFormTicketTransport } from "./form-ticket-transport";

const ask: UploadTicketAsk = {
  formId: "f",
  formVersion: 2,
  fieldKey: "cv",
  fileName: "cv.png",
  mimeType: "image/png",
  bytes: 7,
  sha256: "07".repeat(32),
};

const grant: UploadTicketGrantLike = {
  uploadUrl: "https://r2.test/forms/org/form/cv/t1",
  assetKey: "forms/org/form/cv/t1",
  expiresAt: "2026-12-05T12:05:00Z",
  maxBytes: 1024,
  allowedMimes: ["image/png"],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("form ticket transport", () => {
  it("requests the ticket through the catalog action and reads the grant keyed by requestId", async () => {
    const execute = vi.fn(async () => {});
    const getState = vi.fn((path: string) =>
      path === formUploadTicketStatePath("req-1") ? grant : undefined,
    );
    const transport = createFormTicketTransport({
      execute,
      getState,
      missingGrantMessage: "Ticket refused",
      nextRequestId: () => "req-1",
    });

    await expect(transport.requestTicket(ask)).resolves.toBe(grant);
    expect(execute).toHaveBeenCalledWith({
      action: "requestFormUploadTicket",
      params: { ...ask, requestId: "req-1" },
    });
    expect(getState).toHaveBeenCalledWith(formUploadTicketStatePath("req-1"));
  });

  it("reports the fallback message when the action wrote no grant", async () => {
    const transport = createFormTicketTransport({
      execute: async () => {},
      getState: () => undefined,
      missingGrantMessage: "Ticket refused",
      nextRequestId: () => "req-2",
    });

    await expect(transport.requestTicket(ask)).rejects.toThrow("Ticket refused");
  });

  it("PUTs the bytes to the signed URL with the signed headers and no app credentials", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createFormTicketTransport({
      execute: async () => {},
      getState: () => grant,
      missingGrantMessage: "Ticket refused",
      nextRequestId: () => "req-3",
    });
    const headers = {
      "Content-Type": "image/png",
      "x-amz-checksum-sha256": Buffer.from("07".repeat(32), "hex").toString("base64"),
      "x-amz-meta-sha256": "07".repeat(32),
    };
    const file = {
      name: "cv.png",
      size: 7,
      type: "image/png",
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7]).buffer,
    };

    await expect(transport.put(grant.uploadUrl, headers, file)).resolves.toEqual({
      ok: true,
      status: 200,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(grant.uploadUrl);
    expect(init.method).toBe("PUT");
    expect(init.headers).toEqual(headers);
    expect(init.credentials).toBe("omit");
    expect(init.body).toBeInstanceOf(Blob);
    expect((init.body as Blob).type).toBe("image/png");
  });
});
