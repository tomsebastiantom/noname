import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { registerSnapshotRoutes } from "./snapshots";

const { requireActorMock } = vi.hoisted(() => ({ requireActorMock: vi.fn() }));

vi.mock("../../../../kernel/auth/http/guards", () => ({
  requireActorPermission: requireActorMock,
}));

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "33".repeat(32) }],
});

function snapshot(id: string, cursorCreatedAt: string) {
  return {
    id,
    orgId: "org-1",
    label: `Snapshot ${id}`,
    state: "open" as const,
    createdBy: "admin-1",
    createdAt: new Date(cursorCreatedAt),
    promotedAt: null,
    cursorCreatedAt,
  };
}

const ROWS = [
  snapshot("s-b", "2026-12-09T00:00:00.000001Z"),
  snapshot("s-a", "2026-12-09T00:00:00.000001Z"),
  snapshot("s-c", "2026-12-09T00:00:00.000000Z"),
];

function app(rows: ReturnType<typeof snapshot>[] = ROWS) {
  const storage = {
    listSnapshots: vi.fn(
      async (
        _orgId: string,
        page: {
          limit: number;
          cursor?: { createdAt: string; id: string };
        },
      ) => {
        let ordered = [...rows].sort((left, right) => {
          const byTime = right.cursorCreatedAt.localeCompare(left.cursorCreatedAt);
          if (byTime !== 0) return byTime;
          return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
        });
        if (page.cursor) {
          ordered = ordered.filter(
            (row) =>
              row.cursorCreatedAt < page.cursor!.createdAt ||
              (row.cursorCreatedAt === page.cursor!.createdAt && row.id < page.cursor!.id),
          );
        }
        return ordered.slice(0, page.limit + 1);
      },
    ),
    createSnapshot: vi.fn(),
    getSnapshot: vi.fn(async () => null),
    findDocumentsByIds: vi.fn(async () => []),
    listSnapshotDocuments: vi.fn(async () => []),
    publishToPreview: vi.fn(),
    promoteSnapshot: vi.fn(),
  };
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  registerSnapshotRoutes(routes, {
    storage: storage as never,
    service: {} as never,
    authorization: {} as never,
    cursorCodec: TEST_CURSOR_CODEC,
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json(
        { error: error.message, code: error.code, details: error.details },
        error.httpStatus,
      );
    }
    throw error;
  });
  return { routes, storage };
}

beforeEach(() => {
  requireActorMock.mockReset();
  requireActorMock.mockResolvedValue({ type: "human", userId: "admin-1" });
});

async function page(
  routes: Hono,
  query: string,
): Promise<{ items: Array<{ id: string }>; nextCursor: string | null }> {
  const response = await routes.request(`/snapshots${query ? `?${query}` : ""}`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    data: { items: Array<{ id: string }>; nextCursor: string | null };
  };
  expect(Object.keys(body.data).sort()).toEqual(["items", "nextCursor"]);
  return body.data;
}

describe("GET /snapshots cursor pages", () => {
  it("walks exact microsecond ties oldest-page-last with the shared envelope", async () => {
    const { routes } = app();
    const first = await page(routes, "limit=1");
    expect(first.items.map((row) => row.id)).toEqual(["s-b"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await page(routes, `limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`);
    expect(second.items.map((row) => row.id)).toEqual(["s-a", "s-c"]);
    expect(second.nextCursor).toBeNull();

    const all = await page(routes, "limit=50");
    expect(all.items.map((row) => row.id)).toEqual(["s-b", "s-a", "s-c"]);
    expect(all.nextCursor).toBeNull();
  });

  it("rejects invalid limits, legacy offset, malformed/tampered cursors and keeps the permission", async () => {
    const { routes } = app();
    for (const query of ["limit=0", "limit=1.5", "offset=1", "cursor=not-a-token"]) {
      expect((await routes.request(`/snapshots?${query}`)).status, query).toBe(400);
    }
    const first = await page(routes, "limit=1");
    const token = first.nextCursor!;
    const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    const rejected = await routes.request(`/snapshots?cursor=${encodeURIComponent(tampered)}`);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: "INVALID_CURSOR" });

    requireActorMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    );
    expect((await routes.request("/snapshots")).status).toBe(403);
  });
});
