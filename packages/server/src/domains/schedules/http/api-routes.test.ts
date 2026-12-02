import { PERMISSIONS } from "@noname/auth";
import { scheduleRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../kernel/errors/domain-error";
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
        schedules: [VIEW],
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
      list: vi.fn(async () => ({ schedules: [{ ...VIEW, paused: "false" }], definitions: [] })),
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
