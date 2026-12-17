import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Editor preferences are one row per user in a growing content type. The client must ask the
 * server for that exact `data->>userId` value in one request, never walk every page of the type.
 */
vi.mock("../auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/session")>();
  return { ...actual, sessionUserId: () => "user-1" };
});

import { loadEditorPrefsFromApi } from "./editor-prefs-api";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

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

describe("editor preferences exact lookup", () => {
  it("requests the signed-in user's row with dataField/dataValue in one page request", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url, "http://noname.invalid");
      expect(parsed.pathname).toBe("/api/documents/editor_prefs");
      return jsonResponse({
        data: {
          items: [
            {
              id: "prefs-user-1",
              orgId: "org-1",
              type: "editor_prefs",
              key: "prefs-user-1",
              version: 1,
              schemaVersion: 1,
              segment: "default",
              environment: "live",
              snapshotId: null,
              status: "draft",
              revision: 1,
              baseVersion: null,
              collectionId: null,
              data: { userId: "user-1", palettePins: ["heading"] },
              meta: {},
              createdAt: "2026-12-16T00:00:00.000Z",
              updatedAt: "2026-12-16T00:00:00.000Z",
            },
          ],
          nextCursor: null,
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const loaded = await loadEditorPrefsFromApi();
    expect(loaded?.palettePins).toEqual(["heading"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "http://noname.invalid");
    expect(url.searchParams.get("limit")).toBe("1");
    expect(url.searchParams.get("dataField")).toBe("userId");
    expect(url.searchParams.get("dataValue")).toBe("user-1");
    expect(url.searchParams.get("cursor")).toBeNull();
  });
});
