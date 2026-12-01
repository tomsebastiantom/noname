import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiFetchDataParsed } from "./api";

const contract = z.object({
  layout: z.record(z.string(), z.unknown()).nullable(),
  renderAs: z.enum(["standalone", "shell", "panel", "editor"]),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  // apiHeaders() reads the browser session storage; give the node test environment one.
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

function respond(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

describe("apiFetchDataParsed", () => {
  it("returns the parsed payload", async () => {
    respond({ data: { layout: { root: "page" }, renderAs: "panel" } });

    await expect(apiFetchDataParsed("/api/edge/schema/x", contract)).resolves.toEqual({
      layout: { root: "page" },
      renderAs: "panel",
    });
  });

  it("fails at the boundary when a field is missing", async () => {
    // This is the failure the cast hid: `renderAs` would be undefined and only break the consumer later.
    respond({ data: { layout: null } });

    await expect(apiFetchDataParsed("/api/edge/schema/x", contract)).rejects.toThrow(
      /did not match its contract.*renderAs/,
    );
  });

  it("fails when the payload is of the wrong shape", async () => {
    respond({ data: { layout: [], renderAs: "sidebar" } });

    await expect(apiFetchDataParsed("/api/edge/schema/x", contract)).rejects.toThrow(
      /did not match its contract/,
    );
  });

  it("names the envelope when the body has none", async () => {
    respond({});

    await expect(apiFetchDataParsed("/api/edge/schema/x", contract)).rejects.toThrow(
      /not a \{ data \} envelope/,
    );
  });
});

describe("apiFetchDataParsed keeps transport failures distinct", () => {
  it("rethrows an API failure with its status instead of calling it a contract mismatch", async () => {
    // Wrapping a 404 as "did not match its contract" loses the status and the code, so callers cannot tell "absent" from
    // "drifted" — the same mistake CON-04 removed at the error envelope.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Trace not found", code: "NOT_FOUND" }), {
            status: 404,
          }),
      ),
    );

    await expect(apiFetchDataParsed("/api/x", contract)).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  });
});
