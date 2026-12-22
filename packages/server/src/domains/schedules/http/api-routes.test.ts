import { PERMISSIONS } from "@noname/auth";
import { scheduleRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../kernel/errors/domain-error";
import type { ScheduleRow, ScheduleStore } from "../ports";
import { createScheduleService } from "../service";
import { createScheduleRoutes } from "./api";

/**
 * Route-level contract tests for the schedules surface (CON-03).
 *
 * Only the drift case fails on the parent commit — the valid fixtures pass there too, because the response shape was already
 * correct; what changed is that a *wrong* one is now rejected. The other two are regression guards, and this comment says so.
 *
 * The guard is stubbed with its **real** permission constants, as `api.test.ts` does — a fabricated permission would let a route
 * guarded by the *wrong* key pass, which is the guard's only job.
 */
vi.mock("../../auth/http/middleware", () => ({
  requirePlatformOperator: vi.fn(async () => ({
    userId: "operator-1",
    permissions: [PERMISSIONS.PLATFORM_AUDIT_READ, PERMISSIONS.RELEASES_PLATFORM_WRITE],
  })),
}));

const VIEW = {
  id: "schedule-1",
  definition: "tenant-retention-purge",
  label: null,
  description: "Purge tenants",
  pattern: "0 3 * * *",
  paused: false,
  dryRun: true,
  available: true,
  lastRun: null,
};

function app(schedules: Record<string, unknown>) {
  const routes = createScheduleRoutes(schedules as never);
  const instance = new Hono();
  instance.route("/schedules", routes);
  instance.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return instance;
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

describe("schedule routes satisfy their descriptors", () => {
  it("answers the list with schedules and definitions", async () => {
    const routes = app({
      list: vi.fn(async () => ({
        items: [VIEW],
        nextCursor: null,
        definitions: [
          {
            name: "tenant-retention-purge",
            description: "Purge tenants",
            defaultPattern: "0 3 * * *",
            dryRunDefault: true,
          },
        ],
      })),
    });

    const response = await routes.request("/schedules");

    expect(response.status).toBe(200);
    expect(scheduleRouteTable.list.response.safeParse(await data(response)).success).toBe(true);
  });

  it("answers pause and resume with the shape they share", async () => {
    const pause = app({ setPaused: vi.fn(async () => undefined) });
    const resume = app({ setPaused: vi.fn(async () => undefined) });

    expect(
      await data(await pause.request("/schedules/schedule-1/pause", { method: "POST" })),
    ).toEqual({
      paused: true,
    });
    expect(
      await data(await resume.request("/schedules/schedule-1/resume", { method: "POST" })),
    ).toEqual({ paused: false });
  });

  it("rejects a schedule whose paused flag is the stored text instead of a boolean", async () => {
    // The parent returned this unvalidated: a string where the wire declares a boolean.
    const routes = app({
      list: vi.fn(async () => ({
        items: [{ ...VIEW, paused: "false" }],
        nextCursor: null,
        definitions: [],
      })),
    });

    const response = await routes.request("/schedules");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });

  it("rejects a fractional item count from a handler", async () => {
    // The store's column is an integer, so this used to fail after the run was recorded as ok.
    const routes = app({ execute: vi.fn(async () => ({ items: 1.5, dryRun: true })) });

    const response = await routes.request("/schedules/schedule-1/run", { method: "POST" });
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});

/** A store that only implements the two reads `ensureDefaults`/`list` use; the rest naming the failure is the point. */
function memoryStore(): ScheduleStore {
  const rows: ScheduleRow[] = [];
  let sequence = 0;
  const createdAt = new Date("2026-12-09T00:00:00.000Z");
  const unused = async (): Promise<never> => {
    throw new Error("not used by this test");
  };
  return {
    async findById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async list() {
      return rows.map((row) => ({ ...row }));
    },
    async listPage(page) {
      return rows.slice(0, page.limit + 1).map((row) => ({
        ...row,
        cursorCreatedAt: row.createdAt.toISOString(),
      }));
    },
    async recentRuns() {
      return [];
    },
    async insertSchedule(input) {
      sequence += 1;
      const row: ScheduleRow = {
        id: `schedule-${sequence}`,
        definition: input.definition,
        label: input.label ?? null,
        pattern: input.pattern,
        paused: input.paused ?? "false",
        dryRun: input.dryRun ?? "true",
        isDefault: input.isDefault ?? "false",
        lockedUntil: null,
        lockedBy: null,
        createdAt,
        createdBy: input.createdBy ?? null,
      };
      rows.push(row);
      return row;
    },
    deleteSchedule: unused,
    updateSchedule: unused,
    runsPage: unused,
    insertRun: unused,
    updateRun: unused,
    markStaleRuns: unused,
    claimSchedule: unused,
    releaseSchedule: unused,
  };
}

describe("the replay-retention sweep on the schedules surface", () => {
  it("appears in list with its daily default, dry, and with a handler behind it", async () => {
    // What an operator sees after a deployment: the definition, and the default schedule created from it. This is the
    // observation path the coordinator uses (`/admin/platform` reads this response).
    const service = createScheduleService({
      store: memoryStore(),
      handlers: { "replay-retention-sweep": async ({ dryRun }) => ({ items: 0, dryRun }) },
    });
    await service.ensureDefaults();

    const response = await app(service as unknown as Record<string, unknown>).request("/schedules");
    const payload = (await data(response)) as {
      items: Array<{
        definition: string;
        pattern: string;
        paused: boolean;
        dryRun: boolean;
        available: boolean;
      }>;
      definitions: Array<{ name: string; defaultPattern: string; dryRunDefault: boolean }>;
    };

    expect(response.status).toBe(200);
    expect(scheduleRouteTable.list.response.safeParse(payload).success).toBe(true);

    expect(
      payload.definitions.find((item) => item.name === "replay-retention-sweep"),
    ).toMatchObject({ defaultPattern: "30 4 * * *", dryRunDefault: true });
    expect(payload.items.find((row) => row.definition === "replay-retention-sweep")).toMatchObject({
      pattern: "30 4 * * *",
      paused: false,
      dryRun: true,
      available: true,
    });
  });
});
