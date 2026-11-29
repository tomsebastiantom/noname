import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPublishableKey, getPublishableKey, setPublishableKey } from "./publishable-key";

function bootstrapResponse(key: string | null) {
  return new Response(JSON.stringify({ data: { publishableKey: key } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  clearPublishableKey();
  vi.stubGlobal("window", { location: { hostname: "yogastore.localhost" } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("getPublishableKey", () => {
  it("uses the value delivered with the boot document without fetching", async () => {
    setPublishableKey("pk_from_boot");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await expect(getPublishableKey()).resolves.toBe("pk_from_boot");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("fetches the boot document once and reuses it", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => bootstrapResponse("pk_fetched"));

    await expect(getPublishableKey()).resolves.toBe("pk_fetched");
    await expect(getPublishableKey()).resolves.toBe("pk_fetched");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/bootstrap");
  });

  it("shares one refetch between concurrent callers that noticed the same stale key", async () => {
    setPublishableKey("pk_old");
    let resolveFetch: (value: Response) => void = () => {};
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const first = getPublishableKey(true);
    const second = getPublishableKey(true);
    resolveFetch(bootstrapResponse("pk_new"));

    await expect(Promise.all([first, second])).resolves.toEqual(["pk_new", "pk_new"]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("returns null when the boot document is unreachable", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new Error("offline");
    });

    await expect(getPublishableKey(true)).resolves.toBeNull();
  });
});
