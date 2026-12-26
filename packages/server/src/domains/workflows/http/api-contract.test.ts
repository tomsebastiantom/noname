import { workflowRouteTable } from "@noname/contracts/workflows";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCursorCodec } from "../../../kernel/http/pagination";
import * as EventQueue from "../event-queue";
import type { WorkflowService } from "../service";
import { definitionRow, runView, workflowView } from "../testing/rows";
import { createWorkflowTokenService } from "../token-service";
import { createMemoryWorkflowTokenStore } from "../token-store";
import { createWorkflowsRoutes } from "./api";

/**
 * The route table and the mounted router are the same set — in **both** directions.
 *
 * This is the bug the contract's own comment records: a hand-derived path map once spelled a different base path
 * than the server mounted, so every client call 404'd and no test noticed. The SDK is generated from this table,
 * which makes the table a client-facing artifact: an entry with no route is a broken SDK method, and a route with no
 * entry is a surface no generated client can reach. Both fail here.
 */

const { requireAuthMock, requireActorPermissionMock } = vi.hoisted(() => ({
  requireAuthMock: vi.fn(),
  requireActorPermissionMock: vi.fn(),
}));

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedUser: requireAuthMock,
  requireActorPermission: requireActorPermissionMock,
  requireAuthenticatedActor: requireActorPermissionMock,
}));

function harness() {
  const store = createMemoryWorkflowTokenStore();
  const cursorCodec = createCursorCodec({
    keys: [{ version: "test", secret: "22".repeat(32) }],
  });
  const tokens = createWorkflowTokenService({
    store,
    now: () => new Date("2026-12-05T10:00:00.000Z"),
    cursorCodec,
  });
  const service = {
    listWorkflows: vi.fn(async () => [workflowView()]),
    listWorkflowPage: vi.fn(async () => ({ items: [workflowView()], nextCursor: null })),
    getWorkflow: vi.fn(async () => workflowView()),
    createWorkflow: vi.fn(async () => ({ ok: true, value: workflowView() })),
    saveDraft: vi.fn(async () => ({ ok: true, value: workflowView() })),
    publishWorkflow: vi.fn(async () => ({ ok: true, value: workflowView() })),
    retire: vi.fn(async () => ({
      ok: true,
      value: {
        definition: definitionRow({ status: "archived" }),
        callers: { published: 0, names: [] },
      },
    })),
    getDocument: vi.fn(async () => definitionRow()),
    listDocuments: vi.fn(async () => [definitionRow()]),
    listRuns: vi.fn(async () => ({ items: [], nextCursor: null })),
    startRun: vi.fn(async () => ({ ok: true, value: runView() })),
    getRun: vi.fn(async () => runView()),
    resumeRun: vi.fn(async () => ({ ok: true, value: runView() })),
    cancelRun: vi.fn(async () => ({ ok: true, value: runView() })),
    deliverEvent: vi.fn(async () => ({ delivered: 0, failed: 0 })),
    backlog: vi.fn(async () => ({ waiting: 0, due: 0, oldestWaitingAt: null, parkedOnChild: 0 })),
  } as unknown as WorkflowService;

  const router = createWorkflowsRoutes(service, {
    tokens,
    cursorCodec,
  });
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  app.route("/api/workflows", router);
  return { app, router, service, tokens };
}

describe("every route-table entry is mounted and answers", () => {
  beforeEach(() => {
    requireAuthMock.mockReset();
    requireAuthMock.mockResolvedValue({ userId: "admin-1", userToken: "t", payload: {} });
    requireActorPermissionMock.mockReset();
    requireActorPermissionMock.mockResolvedValue({
      type: "human",
      userId: "admin-1",
      userToken: "t",
      permissions: ["runtime:define", "runtime:read"],
      verticalPermissions: [],
    });
    // The delivery route enqueues to Redis; the request path is what this test is about.
    vi.spyOn(EventQueue, "enqueueWorkflowAdvance").mockResolvedValue(undefined);
  });

  it("answers every entry with a real response (not a router 404)", async () => {
    const { app, tokens } = harness();
    // A real token id, so the DELETE route answers its own not-found rather than a router 404.
    const minted = await tokens.mint({
      orgId: "org-1",
      workflowId: "wf-1",
      createdBy: "admin-1",
    });

    const paramsFor = (operation: string): Record<string, string> => {
      switch (operation) {
        case "revokeToken":
          return { id: minted.record.id };
        case "workflow":
        case "saveWorkflowDraft":
        case "publishWorkflow":
          return { workflowId: "wf-1" };
        case "retireDefinition":
          return { workflowId: "wf-1", versionId: "def-1" };
        default:
          return { id: "run-1" };
      }
    };

    for (const [operation, route] of Object.entries(workflowRouteTable) as Array<
      [string, { method: string; path: string; body?: unknown }]
    >) {
      const path = Object.entries(paramsFor(operation)).reduce(
        (acc, [name, value]) => acc.replace(`:${name}`, encodeURIComponent(value)),
        route.path,
      );
      const response = await app.request(path, {
        method: route.method,
        headers: { "content-type": "application/json" },
        ...(route.method === "GET" || route.method === "DELETE"
          ? {}
          : { body: JSON.stringify(bodyFor(operation)) }),
      });
      // A router-level 404 is Hono's plain "404 Not Found"; every route this table names answers something else,
      // whether that is a success or a refusal.
      expect(
        response.status,
        `${operation} ${route.method} ${route.path} is in the table but the router does not answer it`,
      ).not.toBe(404);
      expect(response.status, `${operation} answered ${response.status}`).toBeLessThan(500);
    }
  });

  it("mounts no workflow route the table does not describe", () => {
    const { router } = harness();
    // The collection route is mounted at "/" under the base and described as the bare base path: both normalise to "/".
    const relative = (path: string) => {
      const trimmed = path.replace(/^\/api\/workflows/, "");
      return trimmed === "" ? "/" : trimmed;
    };
    const mounted = new Set(
      router.routes
        .filter((route) => route.method !== "HEAD")
        .map((route) => `${route.method} ${relative(route.path)}`),
    );
    const described = new Set(
      Object.values(workflowRouteTable).map((route) => `${route.method} ${relative(route.path)}`),
    );

    const undescribed = [...mounted].filter((route) => !described.has(route)).sort();
    // A mounted route with no descriptor is a surface the generated SDK cannot reach — and the shape of a
    // hand-added route that skips the contract.
    expect(undescribed).toEqual([]);
    expect([...described].sort()).toEqual([...mounted].sort());
  });
});

/** The smallest valid body for each POST route in the table. */
function bodyFor(operation: string): unknown {
  switch (operation) {
    case "validate":
      return { document: { name: "order-thanks", trigger: { event: "order.paid" }, steps: [] } };
    case "createWorkflow":
    case "saveWorkflowDraft":
      return { document: { name: "order-thanks", trigger: { event: "order.paid" }, steps: [] } };
    case "startRun":
      return { workflowId: "wf-1" };
    case "deliverEvent":
      return { event: "payment.succeeded" };
    case "mintToken":
      return { workflowId: "wf-1" };
    default:
      return {};
  }
}
