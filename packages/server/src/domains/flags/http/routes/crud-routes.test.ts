import { flagsRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY, USER_ID_KEY } from "../../../../platform/org";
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
    offValue: false,
    targeting: [{ priority: 0, condition: { type: "always" }, value: true }],
    status: "active",
    schemaId: null,
    variantId: null,
    revision: 1,
    createdAt: new Date("2026-11-30T10:00:00.000Z"),
    updatedAt: new Date("2026-11-30T10:00:00.000Z"),
    ...overrides,
  };
}

function app(service: Record<string, unknown>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    c.set(USER_ID_KEY, "user-1");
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

  it("lists every serving flag, including Off flags, through the public route", async () => {
    const offFlag = flag({ status: "inactive" });
    const listPage = vi.fn(async () => ({ items: [offFlag], nextCursor: null }));
    const routes = app({ listPage });

    const response = await routes.request("/public");
    const payload = await body(response);

    expect(response.status).toBe(200);
    expect(listPage).toHaveBeenCalledTimes(1);
    expect(listPage.mock.calls[0]?.[0]).toBe("org-1");
    expect(listPage.mock.calls[0]?.[1]).toEqual({ status: "serving" });
    expect(listPage.mock.calls[0]?.[2]).toMatchObject({ limit: 50, position: null });
    expect(
      flagsRouteTable.publicList.response.safeParse((payload as { data: unknown }).data).success,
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
            flagRevision: 1,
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
            flagRevision: 1,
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

describe("flags Slice D routes", () => {
  const lifecycle = {
    owner: { type: "user", id: "user-1" },
    archived: false,
    usage: {
      signal: "evaluation",
      windowDays: 30,
      count: 2,
      lastUsedAt: "2026-11-30T10:00:00.000Z",
    },
    stale: { isStale: false, reasons: [] },
  };

  it("answers filtered edit history with the shared descriptor", async () => {
    const listRevisionsPage = vi.fn(async () => ({
      items: [
        {
          id: "rev-1",
          orgId: "org-1",
          flagId: "flag-1",
          revision: 2,
          action: "updated",
          actor: { type: "human", id: "alice" },
          changes: [{ field: "description", before: "Old", after: "New" }],
          snapshot: { key: "show_summer_sale", status: "active" },
          createdAt: new Date("2026-11-30T10:00:00.000Z"),
        },
      ],
      nextCursor: null,
    }));
    const routes = app({ listRevisionsPage });
    const response = await routes.request(
      "/flag-1/history?action=updated&actor=alice&changedField=description",
    );
    const payload = await body(response);

    expect(response.status).toBe(200);
    expect(
      flagsRouteTable.history.response.safeParse((payload as { data: unknown }).data).success,
    ).toBe(true);
    expect(listRevisionsPage).toHaveBeenCalledWith(
      "org-1",
      "flag-1",
      { actor: "alice", action: "updated", changedField: "description" },
      expect.objectContaining({ position: null }),
    );
  });

  it("previews through the write-free descriptor without calling evaluate/archive/update", async () => {
    const evaluate = vi.fn();
    const update = vi.fn();
    const archive = vi.fn();
    const preview = vi.fn(async () => ({
      result: {
        flagKey: "show_summer_sale",
        flagId: "flag-1",
        value: true,
        matchedRule: null,
        reason: "default_value",
      },
      evaluatedRevision: 2,
      status: "active" as const,
      wouldServe: true,
    }));
    const routes = app({ preview, evaluate, update, archive });
    const response = await routes.request("/flag-1/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject: { kind: "account", key: "user-1" } }),
    });
    const payload = await body(response);

    expect(response.status).toBe(200);
    expect(
      flagsRouteTable.preview.response.safeParse((payload as { data: unknown }).data).success,
    ).toBe(true);
    expect(preview).toHaveBeenCalledWith(
      "org-1",
      "flag-1",
      expect.objectContaining({
        subject: { kind: "account", key: "user-1" },
        audienceKeys: [],
      }),
    );
    expect(evaluate).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });

  it("unarchives into inactive and assigns owner from the signed-in user by default", async () => {
    const unarchive = vi.fn(async () => flag({ status: "inactive", revision: 3 }));
    const changeOwner = vi.fn(async () => lifecycle);
    const routes = app({ unarchive, changeOwner });

    const unarchived = await routes.request("/flag-1/unarchive", { method: "POST" });
    expect(unarchived.status).toBe(200);
    expect(((await body(unarchived)) as { data: { status: string } }).data.status).toBe("inactive");
    expect(unarchive).toHaveBeenCalledWith("org-1", "flag-1", { type: "human", id: "user-1" });

    const owned = await routes.request("/flag-1/owner", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(owned.status).toBe(200);
    expect(changeOwner).toHaveBeenCalledWith(
      "org-1",
      "flag-1",
      { type: "user", id: "user-1" },
      { type: "human", id: "user-1" },
    );
    expect(
      flagsRouteTable.owner.response.safeParse(((await body(owned)) as { data: unknown }).data)
        .success,
    ).toBe(true);
  });
});
