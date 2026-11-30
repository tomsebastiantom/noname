import { describe, expect, it } from "vitest";
import { resolveExtensionBackends } from "./extension-dispatcher";

/**
 * VER-03, item 4: the dispatcher hard-coded one vertical — `COMMERCE_BACKEND_URL` → `{ extension: "commerce", events:
 * ["stripe/checkout.session.completed"] }`. Core named a vertical, its URL variable and its event. Backends are
 * configuration now, so a second extension needs no core edit.
 */
describe("extension backends", () => {
  it("is empty when nothing is configured", () => {
    expect(resolveExtensionBackends("")).toEqual([]);
    expect(resolveExtensionBackends(undefined)).toEqual([]);
  });

  it("reads any extension, not just one", () => {
    const backends = resolveExtensionBackends(
      JSON.stringify([
        { extension: "commerce", url: "http://commerce.test/hook", events: ["stripe/x"] },
        { extension: "bookings", url: "https://bookings.test/hook", events: ["cal/completed"] },
      ]),
    );

    expect(backends.map((backend) => backend.extension)).toEqual(["commerce", "bookings"]);
  });

  it("refuses a malformed value instead of silently dropping backends", () => {
    // A dispatcher that quietly delivers nothing is the failure this guard exists for.
    expect(() => resolveExtensionBackends("not json")).toThrow(/valid JSON/);
    expect(() => resolveExtensionBackends('{"extension":"commerce"}')).toThrow(
      /must be a JSON array/,
    );
    expect(() => resolveExtensionBackends(JSON.stringify([{ url: "http://x.test" }]))).toThrow(
      /extension/,
    );
    expect(() =>
      resolveExtensionBackends(JSON.stringify([{ extension: "x", url: "ftp://x", events: [] }])),
    ).toThrow(/http/);
    expect(() =>
      resolveExtensionBackends(
        JSON.stringify([{ extension: "x", url: "http://x.test", events: "a" }]),
      ),
    ).toThrow(/events/);
  });

  it("no longer names a vertical in core", async () => {
    const source = await import("node:fs").then((fs) =>
      fs.readFileSync("packages/server/src/domains/integrations/extension-dispatcher.ts", "utf8"),
    );

    expect(source).not.toContain("COMMERCE_BACKEND_URL");
    expect(source).not.toMatch(/extension:\s*"commerce"/);
  });
});
