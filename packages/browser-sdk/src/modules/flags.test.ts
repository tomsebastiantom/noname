import { afterEach, describe, expect, it, vi } from "vitest";
import { createFlagsModule } from "./flags";

const context = () => ({
  subject: { kind: "session" as const, key: "session-1" },
  schemaId: null,
  variantId: null,
  contextProperties: {},
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("flag load outcome", () => {
  it("marks a failed fetch as failed, not as 'no flags'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 503 })),
    );

    const flags = createFlagsModule("https://api.example.com/flags/evaluate", context);
    await vi.waitFor(() => expect(flags.isReady()).toBe(true));

    expect(flags.getStatus()).toBe("failed");
    expect(flags.getLastError()).toMatch(/503/);
    expect(flags.getAll()).toEqual({});
  });

  it("marks a successful fetch as ready", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ evaluations: [{ flagKey: "checkout", value: true }] }), {
            status: 200,
          }),
      ),
    );

    const flags = createFlagsModule("https://api.example.com/flags/evaluate", context);
    await vi.waitFor(() => expect(flags.getStatus()).toBe("ready"));

    expect(flags.get("checkout")).toBe(true);
    expect(flags.getLastError()).toBeNull();
  });
});
