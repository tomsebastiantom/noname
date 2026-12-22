import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { registerAssetRoutes } from "./assets";

const { requireActorMock } = vi.hoisted(() => ({ requireActorMock: vi.fn() }));

vi.mock("../../../auth/http/middleware", () => ({
  requireActorPermission: requireActorMock,
  denyUnless: vi.fn(async () => null),
}));

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "33".repeat(32) }],
});

function asset(id: string, cursorCreatedAt: string) {
  const createdAt = new Date(cursorCreatedAt);
  return {
    cursorCreatedAt,
    asset: {
      id,
      orgId: "org-1",
      type: "asset" as const,
      key: id,
      version: 1,
      schemaVersion: 1,
      segment: "default",
      environment: "live" as const,
      snapshotId: null,
      status: "draft" as const,
      baseVersion: null,
      data: { fileName: id },
      meta: {},
      collectionId: null,
      createdAt,
      updatedAt: createdAt,
    },
  };
}

const ROWS = [
  asset("asset-b", "2026-12-09T00:00:00.000001Z"),
  asset("asset-a", "2026-12-09T00:00:00.000001Z"),
  asset("asset-c", "2026-12-09T00:00:00.000000Z"),
];

function app(rows = ROWS) {
  const list = vi.fn(
    async (
      _orgId: string,
      _grant: unknown,
      page: {
        limit: number;
        position: { createdAt: string; id: string } | null;
      },
    ) => {
      let ordered = [...rows].sort((left, right) => {
        const byTime = right.cursorCreatedAt.localeCompare(left.cursorCreatedAt);
        if (byTime !== 0) return byTime;
        return left.asset.id < right.asset.id ? -1 : left.asset.id > right.asset.id ? 1 : 0;
      });
      if (page.position) {
        ordered = ordered.filter(
          (row) =>
            row.cursorCreatedAt < page.position!.createdAt ||
            (row.cursorCreatedAt === page.position!.createdAt && row.asset.id > page.position!.id),
        );
      }
      return ordered.slice(0, page.limit + 1);
    },
  );
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  registerAssetRoutes(
    routes,
    {
      service: { assets: { list } } as never,
      storage: {} as never,
      authorization: {} as never,
      cursorCodec: TEST_CURSOR_CODEC,
    },
    {} as never,
  );
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json(
        { error: error.message, code: error.code, details: error.details },
        error.httpStatus,
      );
    }
    throw error;
  });
  return { routes, list };
}

beforeEach(() => {
  requireActorMock.mockReset();
  requireActorMock.mockResolvedValue({ type: "human", userId: "editor-1" });
});

async function getPage(
  routes: Hono,
  query = "",
): Promise<{
  items: Array<{ id: string }>;
  nextCursor: string | null;
}> {
  const response = await routes.request(`/assets${query ? `?${query}` : ""}`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    data: { items: Array<{ id: string }>; nextCursor: string | null };
  };
  expect(Object.keys(body.data).sort()).toEqual(["items", "nextCursor"]);
  return body.data;
}

describe("GET /assets cursor pages", () => {
  it("walks newest first with id ascending tie-breaker and a self-contained cursor", async () => {
    const { routes, list } = app();
    const first = await getPage(routes, "limit=1");
    expect(first.items.map((row) => row.id)).toEqual(["asset-a"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(list).toHaveBeenCalledWith(
      "org-1",
      expect.anything(),
      expect.objectContaining({ limit: 1, position: null }),
    );

    const rest = await getPage(routes, `limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`);
    expect(rest.items.map((row) => row.id)).toEqual(["asset-b", "asset-c"]);
    expect(rest.nextCursor).toBeNull();
  });

  it("rejects invalid limits, legacy offset, malformed/wrong-kind cursors and denies a non-editor", async () => {
    const { routes } = app();
    for (const query of ["limit=0", "limit=1.5", "offset=1", "cursor=not-a-token"]) {
      expect((await routes.request(`/assets?${query}`)).status, query).toBe(400);
    }
    const wrongKind = TEST_CURSOR_CODEC.encode({
      kind: "documents.snapshots",
      fingerprint: "0".repeat(64),
      position: ["2026-12-09T00:00:00.000001Z", "asset-b"],
    });
    const rejected = await routes.request(`/assets?cursor=${encodeURIComponent(wrongKind)}`);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { reason: "wrong_kind" },
    });

    requireActorMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    );
    expect((await routes.request("/assets")).status).toBe(403);
  });
});
