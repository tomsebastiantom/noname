import { flagsRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import type { FlagDTO } from "../../ports";
import { registerFlagCrudRoutes } from "./crud";
import type { FlagRouteDeps } from "./deps";

/**
 * Route-level contract test for the flags CRUD surface (CON-03).
 *
 * The helper-level test was not enough: it proved `parseWire` works while `DELETE /api/flags/:id` parsed an archived flag
 * against a `{ deleted: true }` descriptor — a guaranteed 500 that no helper test could see. This drives the real handlers.
 */
const DENY = vi.hoisted(() => ({ denyUnless: vi.fn(async () => undefined) }));
vi.mock("../../../auth/http/middleware", () => DENY);

function flag(overrides: Partial<FlagDTO> = {}): FlagDTO {
  return {
    id: "flag-1",
    orgId: "org-1",
    key: "show_summer_sale",
    type: "boolean",
    description: "Seasonal banner",
    defaultValue: true,
    targeting: [{ priority: 0, condition: { type: "always" }, value: true }],
    status: "active",
    schemaId: null,
    variantId: null,
    createdAt: new Date("2026-11-30T10:00:00.000Z"),
    updatedAt: new Date("2026-11-30T10:00:00.000Z"),
    ...overrides,
  };
}

function app(service: Record<string, unknown>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerFlagCrudRoutes(routes, { service } as unknown as FlagRouteDeps);
  // Mirrors bootstrap's mapping: a DomainError becomes a coded error body (the envelope requires `code`).
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return routes;
}

async function body(response: Response): Promise<unknown> {
  return (await response.json()) as unknown;
}

beforeEach(() => {
  DENY.denyUnless.mockResolvedValue(undefined);
});

describe("flags CRUD routes satisfy their descriptors", () => {
  it("answers the list with a payload the descriptor accepts", async () => {
    const routes = app({
      listPage: vi.fn(async () => ({ items: [flag()], nextCursor: null })),
    });

    const response = await routes.request("/");
    const payload = await body(response);

    expect(response.status).toBe(200);
    expect(
      flagsRouteTable.list.response.safeParse((payload as { data: unknown }).data).success,
    ).toBe(true);
  });

  it("answers a single flag with the by-id descriptor's shape", async () => {
    const routes = app({ get: vi.fn(async () => flag()) });

    const response = await routes.request("/flag-1");

    expect(response.status).toBe(200);
    expect(
      flagsRouteTable.byId.response.safeParse(((await body(response)) as { data: unknown }).data)
        .success,
    ).toBe(true);
  });

  it("answers DELETE with the archived flag, which is what the route does", async () => {
    // The bug this test exists for: parsing the archived flag against a delete-result schema 500s on every call.
    const routes = app({ archive: vi.fn(async () => flag({ status: "archived" })) });

    const response = await routes.request("/flag-1", { method: "DELETE" });

    expect(response.status).toBe(200);
    expect(
      flagsRouteTable.archive.response.safeParse(((await body(response)) as { data: unknown }).data)
        .success,
    ).toBe(true);
  });

  it("fails with a coded error when the service returns an undeclared status", async () => {
    const routes = app({
      listPage: vi.fn(async () => ({
        items: [flag({ status: "paused" as never })],
        nextCursor: null,
      })),
    });

    const response = await routes.request("/");
    const payload = (await body(response)) as { code?: string; error?: string };

    // A server bug, but still a contract-shaped error: the envelope requires a code.
    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });

  it("answers evaluation history with records the contract accepts", async () => {
    const routes = app({
      listEvaluationsPage: vi.fn(async () => ({
        items: [
          {
            id: "eval-1",
            flagId: "flag-1",
            orgId: "org-1",
            subjectKind: "account",
            value: true,
            matchedRule: 0,
            reason: "targeting_match",
            schemaId: null,
            variantId: null,
            evaluatedAt: new Date("2026-11-30T10:00:00.000Z"),
          },
        ],
        nextCursor: null,
      })),
    });

    const response = await routes.request("/flag-1/evaluations");
    const payload = (await body(response)) as { data: unknown };

    expect(response.status).toBe(200);
    expect(flagsRouteTable.evaluations.response.safeParse(payload.data).success).toBe(true);
  });

  it("rejects an evaluation record whose subject kind the contract does not declare", async () => {
    // The descriptor used to be `z.array(z.unknown())`, so this passed through unvalidated.
    const routes = app({
      listEvaluationsPage: vi.fn(async () => ({
        items: [
          {
            id: "eval-1",
            flagId: "flag-1",
            orgId: "org-1",
            subjectKind: "device",
            value: true,
            matchedRule: 0,
            reason: "targeting_match",
            schemaId: null,
            variantId: null,
            evaluatedAt: new Date("2026-11-30T10:00:00.000Z"),
          },
        ],
        nextCursor: null,
      })),
    });

    const response = await routes.request("/flag-1/evaluations");
    const payload = (await body(response)) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});
