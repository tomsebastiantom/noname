import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isReservedPageAddress, resolvePageAddress } from "./page-address";

describe("page address reads", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { cookie: "" });
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["/admin", true],
    ["/admin/settings", true],
    ["/login", true],
    ["/f/contact", true],
    ["/api", true],
    ["/api/agents", true],
    ["/community-pottery-studio", false],
    ["/about", false],
  ])("recognises reserved addresses: %s -> %s", (path, expected) => {
    expect(isReservedPageAddress(path)).toBe(expected);
  });

  it("asks the route resolver with the canonical path and locale", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          data: {
            routeId: "route-1",
            path: "/about",
            locale: "en-US",
            layoutRef: "home",
            contentRef: null,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const resolved = await resolvePageAddress("/about", "en-US");

    expect(resolved).toMatchObject({ routeId: "route-1", path: "/about" });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    const parsed = new URL(url, "http://noname.invalid");
    expect(parsed.pathname).toBe("/api/documents/routes/resolve");
    expect(parsed.searchParams.get("path")).toBe("/about");
    expect(parsed.searchParams.get("locale")).toBe("en-US");
  });

  it("treats an unresolved address as free", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    await expect(resolvePageAddress("/free", "en-US")).resolves.toBeNull();
  });
});
