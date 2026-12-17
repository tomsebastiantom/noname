// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAuthSettings, saveAuthConfig } from "./auth-settings";

/**
 * The client half of the auth config read/write (L60 adds `avatarVisibility`, RFC D11).
 *
 * The setting is read from `/config` — the same document the panel already loads — and written back with the rest of the
 * auth switches. An absent value means the server's default (`team`), never an accidental `public`.
 */
vi.mock("./org", () => ({ requireStoreSlug: () => "yogastore" }));

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const CONFIG = {
  providers: [],
  allowPassword: true,
  allowSignUp: false,
  allowPasswordReset: true,
  requireMfaForAdmin: false,
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadAuthSettings avatar policy", () => {
  function mockLoads(config: Record<string, unknown>): void {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith("/api/auth/yogastore/config")) {
        return jsonResponse({ data: { ...CONFIG, ...config } });
      }
      // Tenant settings and the provider list are unrelated to this assertion: no tenant row is a real answer.
      return new Response("not found", { status: 404 });
    });
  }

  it("reads an explicit public policy", async () => {
    mockLoads({ avatarVisibility: "public" });

    await expect(loadAuthSettings()).resolves.toMatchObject({ avatarVisibility: "public" });
  });

  it("treats an absent policy as the private default", async () => {
    mockLoads({});

    await expect(loadAuthSettings()).resolves.toMatchObject({ avatarVisibility: "team" });
  });

  it("refuses an unknown policy as contract drift rather than guessing a default", async () => {
    mockLoads({ avatarVisibility: "everyone" });

    await expect(loadAuthSettings()).rejects.toThrow(/avatarVisibility/);
  });
});

describe("loadAuthProviderEntries exact lookup", () => {
  it("asks for each built-in provider by dataField/dataValue instead of walking content pages", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const parsed = new URL(String(url), "http://noname.invalid");
      if (parsed.pathname === "/api/auth/yogastore/config") {
        return jsonResponse({ data: CONFIG });
      }
      if (parsed.pathname === "/api/documents/auth_provider") {
        const provider = parsed.searchParams.get("dataValue") ?? "";
        return jsonResponse({
          data: {
            items: [
              {
                id: `provider-${provider}`,
                orgId: "org-1",
                type: "auth_provider",
                key: provider,
                version: 1,
                schemaVersion: 1,
                segment: "default",
                environment: "live",
                snapshotId: null,
                status: "draft",
                revision: 1,
                baseVersion: null,
                collectionId: null,
                data: { provider_key: provider, name: provider, enabled: true },
                meta: {},
                createdAt: "2026-12-16T00:00:00.000Z",
                updatedAt: "2026-12-16T00:00:00.000Z",
              },
            ],
            nextCursor: null,
          },
        });
      }
      return new Response("not found", { status: 404 });
    });

    const result = await loadAuthSettings();
    expect(result.authProviders.map((entry) => entry.providerKey)).toEqual([
      "google",
      "github",
      "apple",
    ]);
    const calls = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.startsWith("/api/documents/auth_provider"));
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      const parsed = new URL(call, "http://noname.invalid");
      expect(parsed.searchParams.get("limit")).toBe("1");
      expect(parsed.searchParams.get("dataField")).toBe("provider_key");
      expect(parsed.searchParams.get("cursor")).toBeNull();
    }
    expect(calls.map((call) => new URL(call, "http://noname.invalid").searchParams.get("dataValue"))).toEqual([
      "google",
      "github",
      "apple",
    ]);
  });
});

describe("saveAuthConfig avatar policy", () => {
  it("sends the chosen visibility with the rest of the auth switches", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ data: CONFIG }));

    await saveAuthConfig({ allowPassword: true, avatarVisibility: "public" });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/yogastore/config");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({
      allowPassword: true,
      avatarVisibility: "public",
    });
  });
});
