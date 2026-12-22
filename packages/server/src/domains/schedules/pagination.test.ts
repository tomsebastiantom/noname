import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../kernel/errors/domain-error";
import { createCursorCodec } from "../../kernel/http/pagination";
import { createScheduleRoutes } from "./http/api";
import type { ScheduleCursorRow, ScheduleRunCursorRow, ScheduleStore } from "./ports";
import { createScheduleService } from "./service";

const { operatorMock } = vi.hoisted(() => ({
  operatorMock: vi.fn(async () => ({
    userId: "operator-1",
    permissions: [PERMISSIONS.PLATFORM_AUDIT_READ, PERMISSIONS.RELEASES_PLATFORM_WRITE],
  })),
}));

vi.mock("../auth/http/middleware", () => ({
  requirePlatformOperator: operatorMock,
}));

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "33".repeat(32) }],
});

function scheduleRow(
  id: string,
  cursorCreatedAt: string,
  overrides: Partial<ScheduleCursorRow> = {},
): ScheduleCursorRow {
  return {
    id,
    definition: "tenant-retention-purge",
    label: null,
    pattern: "0 3 * * *",
    paused: "false",
    dryRun: "true",
    isDefault: "false",
    lockedUntil: null,
    lockedBy: null,
    createdAt: new Date(cursorCreatedAt),
    createdBy: "operator-1",
    cursorCreatedAt,
    ...overrides,
  };
}

function runRow(
  id: string,
  scheduleId: string,
  cursorStartedAt: string,
  overrides: Partial<ScheduleRunCursorRow> = {},
): ScheduleRunCursorRow {
  return {
    id,
    scheduleId,
    definition: "tenant-retention-purge",
    startedAt: new Date(cursorStartedAt),
    finishedAt: null,
    status: "ok",
    items: 1,
    dryRun: "true",
    error: null,
    cursorStartedAt,
    ...overrides,
  };
}

/** In-memory mirror of the Postgres keyset order and predicates used by the store. */
function memoryStore(schedules: ScheduleCursorRow[], runs: ScheduleRunCursorRow[]): ScheduleStore {
  const unused = async (): Promise<never> => {
    throw new Error("not used by this test");
  };
  const byTupleDesc =
    <T extends { id: string }>(key: (row: T) => string) =>
    (a: T, b: T) => {
      const byKey = key(b).localeCompare(key(a));
      if (byKey !== 0) return byKey;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    };
  return {
    async findById(id) {
      return schedules.find((row) => row.id === id) ?? null;
    },
    async list() {
      return [...schedules];
    },
    async listPage(page) {
      let rows = [...schedules].sort(byTupleDesc((row) => row.cursorCreatedAt));
      if (page.position) {
        rows = rows.filter(
          (row) =>
            row.cursorCreatedAt < page.position!.createdAt ||
            (row.cursorCreatedAt === page.position!.createdAt && row.id < page.position!.id),
        );
      }
      return rows.slice(0, page.limit + 1);
    },
    async recentRuns(limit) {
      return [...runs].sort(byTupleDesc((row) => row.cursorStartedAt)).slice(0, limit);
    },
    async runsPage(scheduleId, page) {
      let rows = runs
        .filter((row) => row.scheduleId === scheduleId)
        .sort(byTupleDesc((row) => row.cursorStartedAt));
      if (page.position) {
        rows = rows.filter(
          (row) =>
            row.cursorStartedAt < page.position!.startedAt ||
            (row.cursorStartedAt === page.position!.startedAt && row.id < page.position!.id),
        );
      }
      return rows.slice(0, page.limit + 1);
    },
    insertSchedule: unused,
    deleteSchedule: unused,
    updateSchedule: unused,
    insertRun: unused,
    updateRun: unused,
    markStaleRuns: unused,
    claimSchedule: unused,
    releaseSchedule: unused,
  };
}

function app(store: ScheduleStore) {
  const service = createScheduleService(
    { store, handlers: {} },
    { cursorCodec: TEST_CURSOR_CODEC },
  );
  const routes = createScheduleRoutes(service, { cursorCodec: TEST_CURSOR_CODEC });
  const instance = new Hono();
  instance.route("/schedules", routes);
  instance.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json(
        { error: error.message, code: error.code, details: error.details },
        error.httpStatus,
      );
    }
    throw error;
  });
  return instance;
}

const STORE = memoryStore(
  [
    // Same millisecond but distinct microseconds: only the exact literal keyset can page them.
    scheduleRow("s-a", "2026-12-09T00:00:00.000001Z"),
    scheduleRow("s-b", "2026-12-09T00:00:00.000001Z"),
    scheduleRow("s-c", "2026-12-09T00:00:00.000000Z"),
  ],
  [
    runRow("r-a", "s-a", "2026-12-09T01:00:00.000001Z"),
    runRow("r-b", "s-a", "2026-12-09T01:00:00.000001Z"),
    runRow("r-c", "s-a", "2026-12-09T01:00:00.000000Z"),
    runRow("r-other", "s-b", "2026-12-09T02:00:00.000000Z"),
  ],
);

beforeEach(() => {
  operatorMock.mockReset();
  operatorMock.mockResolvedValue({
    userId: "operator-1",
    permissions: [PERMISSIONS.PLATFORM_AUDIT_READ, PERMISSIONS.RELEASES_PLATFORM_WRITE],
  });
});

async function pageIds(routes: Hono, path: string, limit: number, query = ""): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let index = 0; index < 20; index += 1) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    for (const [key, value] of new URLSearchParams(query)) params.set(key, value);
    const response = await routes.request(`${path}?${params}`);
    expect(response.status).toBe(200);
    const data = ((await response.json()) as { data: Record<string, unknown> }).data;
    expect(Object.keys(data).sort()).toEqual(
      path.endsWith("/runs") ? ["items", "nextCursor"] : ["definitions", "items", "nextCursor"],
    );
    ids.push(
      ...(data.items as Array<Record<string, string>>).map((item) => item.id ?? item.startedAt),
    );
    cursor = data.nextCursor as string | null;
    if (!cursor) return ids;
  }
  throw new Error("schedule walk did not terminate");
}

describe("schedule cursor pages", () => {
  it("walks schedules by exact (createdAt DESC, id DESC) at limits 1 and 2", async () => {
    const routes = app(STORE);
    expect(await pageIds(routes, "/schedules", 1)).toEqual(["s-b", "s-a", "s-c"]);
    expect(await pageIds(routes, "/schedules", 2)).toEqual(["s-b", "s-a", "s-c"]);
  });

  it("walks one schedule's runs across microseconds ties without another schedule's rows", async () => {
    const routes = app(STORE);
    // ScheduleRun DTO has startedAt but no id; all three tied rows share startedAt here, so the
    // walk length is what proves each row was returned exactly once.
    expect((await pageIds(routes, "/schedules/s-a/runs", 1)).length).toBe(3);
    expect((await pageIds(routes, "/schedules/s-a/runs", 2)).length).toBe(3);
  });

  it("changes page size without losing the keyset position", async () => {
    const routes = app(STORE);
    const first = await routes.request("/schedules?limit=1");
    const firstPage = (
      (await first.json()) as { data: { items: Array<{ id: string }>; nextCursor: string } }
    ).data;
    expect(firstPage.items.map((item) => item.id)).toEqual(["s-b"]);
    const rest = await routes.request(
      `/schedules?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor)}`,
    );
    const restPage = (
      (await rest.json()) as { data: { items: Array<{ id: string }>; nextCursor: string | null } }
    ).data;
    expect(restPage.items.map((item) => item.id)).toEqual(["s-a", "s-c"]);
    expect(restPage.nextCursor).toBeNull();
  });

  it("refuses cursors for another collection/query with named 400s", async () => {
    const routes = app(STORE);
    const first = await routes.request("/schedules/s-a/runs?limit=1");
    const cursor = ((await first.json()) as { data: { nextCursor: string } }).data.nextCursor;

    const otherSchedule = await routes.request(
      `/schedules/s-b/runs?limit=1&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(otherSchedule.status).toBe(400);
    expect(await otherSchedule.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { reason: "wrong_query" },
    });

    const listWithRunsCursor = await routes.request(
      `/schedules?limit=1&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(listWithRunsCursor.status).toBe(400);
    expect(await listWithRunsCursor.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { reason: "wrong_kind" },
    });
  });

  it("rejects invalid limits, offset, malformed/tampered cursors and enforces the read permission", async () => {
    const routes = app(STORE);
    for (const query of ["limit=0", "limit=1.5", "offset=1"]) {
      expect((await routes.request(`/schedules?${query}`)).status, query).toBe(400);
    }
    for (const query of ["limit=0", "offset=1", "cursor=not-a-token"]) {
      expect((await routes.request(`/schedules/s-a/runs?${query}`)).status, query).toBe(400);
    }

    const first = await routes.request("/schedules?limit=1");
    const token = ((await first.json()) as { data: { nextCursor: string } }).data.nextCursor;
    const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    const rejected = await routes.request(`/schedules?cursor=${encodeURIComponent(tampered)}`);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: "INVALID_CURSOR" });

    operatorMock.mockResolvedValue({
      userId: "operator-1",
      permissions: [PERMISSIONS.RELEASES_PLATFORM_WRITE],
    });
    expect((await routes.request("/schedules")).status).toBe(403);
    expect((await routes.request("/schedules/s-a/runs")).status).toBe(403);
  });
});
