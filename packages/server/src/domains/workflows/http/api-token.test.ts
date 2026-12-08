import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowService } from "../service";
import { definitionRow, runView, summaryRow } from "../testing/rows";
import { createWorkflowTokenService, type WorkflowTokenService } from "../token-service";
import { createMemoryWorkflowTokenStore } from "../token-store";
import { createWorkflowsRoutes } from "./api";

/**
 * The scoped workflow token at the **route** boundary (A3 §3): a credential that starts and delivers for one tenant
 * and one workflow, with no human session, plus the refusals that make the scope real.
 *
 * The envelope and the service are tested on their own (`token.test.ts`, `token-service.test.ts`); this file is the
 * wire half — which route accepts which verb, what happens when the credential names another workflow or tenant, and
 * that the **human guard is never reached** on the token path.
 */

const { requireAuthMock, requireActorPermissionMock } = vi.hoisted(() => ({
  requireAuthMock: vi.fn(),
  requireActorPermissionMock: vi.fn(),
}));

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedUser: requireAuthMock,
  requireActorPermission: requireActorPermissionMock,
}));

const NOW = new Date("2026-12-05T10:00:00.000Z");

function harness(options: { tokens?: WorkflowTokenService } = {}) {
  const store = createMemoryWorkflowTokenStore();
  const tokens = options.tokens ?? createWorkflowTokenService({ store, now: () => NOW });
  const service = {
    startRun: vi.fn(async () => ({ ok: true, value: runView() })),
    getRun: vi.fn(async () => runView()),
    resumeRun: vi.fn(async () => ({ ok: true, value: runView() })),
    cancelRun: vi.fn(async () => ({
      ok: true,
      value: runView({ run: { status: "cancelled" as const } }),
    })),
    listRuns: vi.fn(async () => ({ runs: [summaryRow()], total: 1 })),
    // The mint route resolves the workflow name against the tenant's definitions (a credential for a name that
    // cannot exist is refused at the mint, not discovered at the first start).
    listDefinitions: vi.fn(async () => [definitionRow()]),
    backlog: vi.fn(async () => ({ waiting: 0, due: 0, oldestWaitingAt: null, parkedOnChild: 0 })),
  } as unknown as WorkflowService;

  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  routes.route("/api/workflows", createWorkflowsRoutes(service, { tokens }));
  return { routes, service, tokens, store };
}

async function mint(
  tokens: WorkflowTokenService,
  input: Partial<{
    orgId: string;
    workflow: string;
    scopes: ("start" | "deliver" | "read")[];
    ttlMs: number;
  }> = {},
) {
  return tokens.mint({
    orgId: input.orgId ?? "org-1",
    workflow: input.workflow ?? "order-thanks",
    createdBy: "admin-1",
    ...(input.scopes ? { scopes: input.scopes } : {}),
    ...(input.ttlMs ? { ttlMs: input.ttlMs } : {}),
  });
}

function post(routes: Hono, path: string, body: unknown, token?: string) {
  return routes.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function get(routes: Hono, path: string, token?: string) {
  return routes.request(path, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

describe("scoped workflow token accepted", () => {
  beforeEach(() => {
    requireActorPermissionMock.mockReset();
    requireAuthMock.mockReset();
  });

  it("starts a run for its own workflow without a human session", async () => {
    const { routes, service, tokens } = harness();
    const { token, record } = await mint(tokens);

    const response = await post(routes, "/api/workflows/runs", { name: "order-thanks" }, token);

    expect(response.status).toBe(200);
    expect(service.startRun).toHaveBeenCalledWith(
      "org-1",
      { kind: "workflow-token", id: record.id },
      expect.objectContaining({ name: "order-thanks" }),
      // A scoped credential carries no tenant permissions, so a run it starts can never export.
      [],
    );
    // The human guard is never consulted on the token path: this is a machine caller, not a session.
    expect(requireActorPermissionMock).not.toHaveBeenCalled();
    expect(requireAuthMock).not.toHaveBeenCalled();
  });

  it("reads the run it is scoped to, and its timeline", async () => {
    const { routes, tokens } = harness();
    const { token } = await mint(tokens, { scopes: ["read"] });

    const run = await get(routes, "/api/workflows/runs/run-1", token);
    expect(run.status).toBe(200);

    const events = await get(routes, "/api/workflows/runs/run-1/events?afterSeq=0", token);
    expect(events.status).toBe(200);
    const body = (await events.json()) as { data: { runId: string } };
    expect(body.data.runId).toBe("run-1");
  });

  it("lists only its own workflow's runs", async () => {
    const { routes, service, tokens } = harness();
    const { token } = await mint(tokens, { scopes: ["read"] });

    const response = await get(routes, "/api/workflows/runs", token);
    expect(response.status).toBe(200);
    // The scope is applied, not trusted: the filter names the token's workflow even though the caller passed none.
    expect(service.listRuns).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ name: "order-thanks" }),
    );
  });

  it("delivers an event into its own workflow only", async () => {
    const enqueue = vi
      .spyOn(await import("../event-queue"), "enqueueWorkflowAdvance")
      .mockResolvedValue(undefined);
    const { routes, tokens } = harness();
    const { token } = await mint(tokens, { scopes: ["deliver"] });

    const response = await post(
      routes,
      "/api/workflows/events",
      { event: "payment.succeeded", correlationKey: "cust-1" },
      token,
    );

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ data: { accepted: true } });
    // The delivery is narrowed in the job: the worker must not resolve another workflow's waits on the same event.
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        event: "payment.succeeded",
        correlationKey: "cust-1",
        workflow: "order-thanks",
      }),
    );
    enqueue.mockRestore();
  });

  it("resumes and cancels its own run", async () => {
    const { routes, service, tokens } = harness();
    const startToken = await mint(tokens, { scopes: ["start"] });
    const deliverToken = await mint(tokens, { scopes: ["deliver"] });

    const cancelled = await post(routes, "/api/workflows/runs/run-1/cancel", {}, startToken.token);
    expect(cancelled.status).toBe(200);
    expect(service.cancelRun).toHaveBeenCalledWith(
      "org-1",
      { kind: "workflow-token", id: startToken.record.id },
      "run-1",
    );

    const resumed = await post(routes, "/api/workflows/runs/run-1/resume", {}, deliverToken.token);
    expect(resumed.status).toBe(200);
  });
});

describe("scoped workflow token refused", () => {
  beforeEach(() => {
    requireActorPermissionMock.mockReset();
    requireAuthMock.mockReset();
  });

  it("refuses another workflow's run with the explicit mismatch code", async () => {
    const { routes, tokens } = harness();
    const { token } = await mint(tokens, { workflow: "order-thanks", scopes: ["read"] });

    const response = await get(routes, "/api/workflows/runs/run-1", token);
    // The fixture run is `order-thanks`; make the token a different workflow's and assert the refusal on a run the
    // service returns as another workflow's.
    const other = await mint(tokens, { workflow: "welcome-series", scopes: ["read"] });
    const refused = await get(routes, "/api/workflows/runs/run-1", other.token);
    expect(refused.status).toBe(403);
    const body = (await refused.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_WORKFLOW_MISMATCH");
    // And its own workflow still works.
    expect(response.status).toBe(200);
  });

  it("refuses starting a workflow it is not scoped to", async () => {
    const { routes, service, tokens } = harness();
    const { token } = await mint(tokens, { workflow: "order-thanks" });

    const response = await post(routes, "/api/workflows/runs", { name: "welcome-series" }, token);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_WORKFLOW_MISMATCH");
    expect(service.startRun).not.toHaveBeenCalled();
  });

  it("refuses listing another workflow's runs", async () => {
    const { routes, tokens } = harness();
    const { token } = await mint(tokens, { workflow: "order-thanks", scopes: ["read"] });

    const response = await get(routes, "/api/workflows/runs?name=welcome-series", token);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_WORKFLOW_MISMATCH");
  });

  it("refuses a credential whose tenant disagrees with the request's tenant", async () => {
    const { routes, tokens } = harness();
    const { token } = await mint(tokens, { orgId: "org-2" });

    // The route's harness asserts org-1 (the edge's HMAC organisation); the credential is org-2's.
    const response = await post(routes, "/api/workflows/runs", { name: "order-thanks" }, token);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_TENANT_MISMATCH");
  });

  it("refuses a revoked credential", async () => {
    const { routes, tokens } = harness();
    const { token, record } = await mint(tokens);
    await tokens.revoke("org-1", record.id);

    const response = await post(routes, "/api/workflows/runs", { name: "order-thanks" }, token);
    expect(response.status).toBe(401);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_TOKEN_REVOKED");
  });

  it("refuses an expired credential", async () => {
    // A clock the credential can outlive: mint at NOW, then evaluate at NOW + 6 minutes.
    let now = NOW;
    const store = createMemoryWorkflowTokenStore();
    const tokens = createWorkflowTokenService({ store, now: () => now });
    const { routes } = harness({ tokens });
    const { token } = await mint(tokens, { ttlMs: 5 * 60 * 1000 });

    now = new Date(NOW.getTime() + 6 * 60 * 1000);
    const response = await post(routes, "/api/workflows/runs", { name: "order-thanks" }, token);
    expect(response.status).toBe(401);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_TOKEN_EXPIRED");
  });

  it("refuses a verb the credential does not hold", async () => {
    const { routes, tokens } = harness();
    const { token } = await mint(tokens, { scopes: ["read"] });

    const response = await post(routes, "/api/workflows/runs", { name: "order-thanks" }, token);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_SCOPE_DENIED");
  });

  it("refuses a forged credential", async () => {
    const { routes } = harness();
    const response = await post(
      routes,
      "/api/workflows/runs",
      { name: "order-thanks" },
      "nnwf_forged.sig",
    );
    expect(response.status).toBe(401);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_TOKEN_INVALID");
  });

  it("refuses a token on the authoring and token-management surface", async () => {
    const { routes, tokens } = harness();
    const { token } = await mint(tokens);

    const attempts = [
      await post(routes, "/api/workflows/definitions", {}, token),
      await post(routes, "/api/workflows/tokens", { workflow: "order-thanks" }, token),
      await get(routes, "/api/workflows/backlog", token),
      await get(routes, "/api/workflows/tokens", token),
      await routes.request("/api/workflows/tokens/some-id", {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      }),
    ];
    for (const response of attempts) {
      expect(response.status).toBe(403);
      const payload = (await response.json()) as { code: string };
      // A credential that could mint credentials, publish definitions or read the tenant's queue would not be scoped.
      expect(payload.code).toBe("FORBIDDEN");
    }
  });

  it("answers 503 when the deployment has no token store at all", async () => {
    const routes = new Hono();
    routes.use("*", async (c, next) => {
      c.set("orgId", "org-1");
      await next();
    });
    const service = {
      startRun: vi.fn(async () => ({ ok: true, value: runView() })),
    } as unknown as WorkflowService;
    // No `tokens`: the deployment cannot check revocation, so it must refuse rather than verify a signature only.
    routes.route("/api/workflows", createWorkflowsRoutes(service));

    const response = await post(
      routes,
      "/api/workflows/runs",
      { name: "order-thanks" },
      "nnwf_abc.def",
    );
    expect(response.status).toBe(503);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_TOKEN_STORE_UNAVAILABLE");
    expect(service.startRun).not.toHaveBeenCalled();
  });
});

describe("token management routes (session only)", () => {
  beforeEach(() => {
    requireActorPermissionMock.mockReset();
    requireAuthMock.mockReset();
    requireActorPermissionMock.mockResolvedValue({
      type: "human",
      userId: "admin-1",
      userToken: "t",
      permissions: ["machines:define"],
      verticalPermissions: [],
    });
  });

  it("mints a credential once and lists only its summary", async () => {
    const { routes } = harness();

    const minted = await post(routes, "/api/workflows/tokens", {
      workflow: "order-thanks",
      scopes: ["start", "read"],
      ttlMinutes: 60,
    });
    expect(minted.status).toBe(200);
    const mintedBody = (await minted.json()) as {
      data: { token: string; id: string; workflow: string; scopes: string[]; expiresAt: string };
    };
    expect(mintedBody.data.token.startsWith("nnwf_")).toBe(true);
    expect(mintedBody.data.workflow).toBe("order-thanks");
    expect(mintedBody.data.scopes).toEqual(["start", "read"]);
    expect(mintedBody.data.expiresAt).toBe(new Date(NOW.getTime() + 60 * 60 * 1000).toISOString());

    const list = await get(routes, "/api/workflows/tokens");
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { data: { tokens: Record<string, unknown>[] } };
    expect(listBody.data.tokens).toHaveLength(1);
    // The list never carries the credential itself.
    expect(JSON.stringify(listBody.data.tokens)).not.toContain(mintedBody.data.token);
  });

  it("revokes by id and answers not-found for an unknown id", async () => {
    const { routes } = harness();
    const minted = await post(routes, "/api/workflows/tokens", { workflow: "order-thanks" });
    const { data } = (await minted.json()) as { data: { id: string } };

    const revoked = await routes.request(`/api/workflows/tokens/${data.id}`, { method: "DELETE" });
    expect(revoked.status).toBe(200);
    const revokedBody = (await revoked.json()) as { data: { revokedAt: string | null } };
    expect(revokedBody.data.revokedAt).not.toBeNull();

    const missing = await routes.request("/api/workflows/tokens/nope", { method: "DELETE" });
    expect(missing.status).toBe(404);
  });

  it("rejects a malformed mint request", async () => {
    const { routes } = harness();
    const response = await post(routes, "/api/workflows/tokens", { workflow: "" });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("BAD_REQUEST");
  });
});

describe("the token surface's refusal codes are the contract's set", () => {
  it("uses only codes the clients know", async () => {
    const { WORKFLOW_TOKEN_ERROR_CODES } = await import("@noname/contracts/workflows");
    const { routes, tokens } = harness();
    const { token } = await mint(tokens, { workflow: "order-thanks" });

    const responses = [
      await post(routes, "/api/workflows/runs", { name: "welcome-series" }, token),
      await post(routes, "/api/workflows/definitions", {}, token),
      await post(routes, "/api/workflows/runs", { name: "order-thanks" }, "nnwf_nonsense.sig"),
    ];
    for (const response of responses) {
      const body = (await response.json()) as { code: string };
      // `FORBIDDEN` is the envelope's generic code (a token on a session-only route); everything else is from the
      // token vocabulary. A code the contract does not declare is a client that has to guess.
      const known =
        (WORKFLOW_TOKEN_ERROR_CODES as readonly string[]).includes(body.code) ||
        body.code === "FORBIDDEN";
      expect(known, `${body.code} is not a declared workflow token code`).toBe(true);
    }
  });
});

/**
 * The scope matrix, derived from the route table (spec P2-2).
 *
 * The table says which verb each token-accepting route needs (`auth: "either"` + `tokenScope`), and this test drives
 * every one of those routes twice: with a credential holding the verb, and with one holding a different verb. A new
 * token-accepting route therefore cannot be added without either publishing its verb — the first assertion — or
 * failing the behavioral check that the route enforces it.
 */
describe("the scope map is machine-readable and enforced", () => {
  /**
   * The verb a route declares. Read structurally because the table is a union: the session entries have no
   * `tokenScope` key at all, which is the point (that absence is what the first test asserts).
   */
  const tokenScopeOf = (route: object): string | undefined =>
    (route as { tokenScope?: string }).tokenScope;

  beforeEach(() => {
    requireActorPermissionMock.mockReset();
    requireAuthMock.mockReset();
  });

  it("every token-accepting route declares a verb, and no session route does", async () => {
    const { workflowRouteTable } = await import("@noname/contracts/workflows");
    for (const [operation, route] of Object.entries(workflowRouteTable)) {
      if (route.auth === "either") {
        expect(
          tokenScopeOf(route),
          `${operation} accepts a token but declares no tokenScope`,
        ).toBeDefined();
      } else {
        expect(
          tokenScopeOf(route),
          `${operation} is session-only but declares a tokenScope`,
        ).toBeUndefined();
      }
    }
  });

  it("accepts each route's own verb and refuses a different one", async () => {
    const { workflowRouteTable } = await import("@noname/contracts/workflows");
    const enqueue = vi
      .spyOn(await import("../event-queue"), "enqueueWorkflowAdvance")
      .mockResolvedValue(undefined);
    const { routes, tokens } = harness();

    const eitherRoutes = Object.entries(workflowRouteTable).filter(
      ([, route]) => route.auth === "either",
    ) as Array<
      [string, { method: string; path: string; tokenScope: "start" | "deliver" | "read" }]
    >;

    const callAs = async (
      route: { method: string; path: string },
      body: unknown,
      token: string,
    ) => {
      const path = route.path.replace(":id", "run-1");
      const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
      return route.method === "GET"
        ? routes.request(path, { headers })
        : routes.request(path, { method: route.method, headers, body: JSON.stringify(body) });
    };
    const bodyForCall = (operation: string): unknown =>
      operation === "startRun"
        ? { name: "order-thanks" }
        : operation === "deliverEvent"
          ? { event: "payment.succeeded" }
          : {};

    for (const [operation, route] of eitherRoutes) {
      const own = await mint(tokens, { scopes: [route.tokenScope] });
      const accepted = await callAs(route, bodyForCall(operation), own.token);
      expect(accepted.status, `${operation} with its own verb "${route.tokenScope}"`).toBeLessThan(
        400,
      );

      const otherVerb = route.tokenScope === "read" ? "start" : "read";
      const wrong = await mint(tokens, { scopes: [otherVerb] });
      const refused = await callAs(route, bodyForCall(operation), wrong.token);
      expect(refused.status, `${operation} with the wrong verb should be refused`).toBe(403);
      const payload = (await refused.json()) as { code: string };
      expect(payload.code).toBe("WORKFLOW_SCOPE_DENIED");
    }

    enqueue.mockRestore();
  });
});

describe("the authoring surface answers a token with a coded refusal", () => {
  beforeEach(() => {
    requireActorPermissionMock.mockReset();
    requireAuthMock.mockReset();
  });

  it("refuses a workflow token on the manifest and the publish gate", async () => {
    const { routes, tokens } = harness();
    const { token } = await mint(tokens);

    const capabilities = await get(routes, "/api/workflows/capabilities", token);
    expect(capabilities.status).toBe(403);
    expect(((await capabilities.json()) as { code: string }).code).toBe("FORBIDDEN");

    const validate = await post(routes, "/api/workflows/validate", { document: {} }, token);
    expect(validate.status).toBe(403);
    expect(((await validate.json()) as { code: string }).code).toBe("FORBIDDEN");
  });
});

describe("mint refuses a workflow that does not exist", () => {
  beforeEach(() => {
    requireActorPermissionMock.mockReset();
    requireAuthMock.mockReset();
    requireActorPermissionMock.mockResolvedValue({
      type: "human",
      userId: "admin-1",
      userToken: "t",
      permissions: ["machines:define"],
      verticalPermissions: [],
    });
  });

  it("answers 422 for an unknown name instead of minting an unusable credential", async () => {
    const { routes } = harness();
    const response = await post(routes, "/api/workflows/tokens", { workflow: "no-such-flow" });
    expect(response.status).toBe(422);
    const body = (await response.json()) as { code: string; error: string };
    expect(body.code).toBe("UNPROCESSABLE");
    expect(body.error).toContain("no-such-flow");
  });

  it("mints for a fully retired name, and says what that credential can still do", async () => {
    // Recorded consequence (RFC-WORKFLOW-005 §7): a token is not only a start verb. A token for a retired workflow can
    // still read its runs and deliver the events its **parked** runs await — exactly what an operator needs after
    // retiring one. Its `start` verb is refused by the *service* with WORKFLOW_RETIRED (governance.test.ts), so refusing
    // the mint here would remove a legitimate capability to prevent a refusal that already exists.
    const { routes, service } = harness();
    (service.listDefinitions as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      definitionRow({ status: "archived" }),
    ]);

    const response = await post(routes, "/api/workflows/tokens", { workflow: "order-thanks" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { workflow: string; scopes: string[] } };
    expect(body.data.workflow).toBe("order-thanks");
    // The mint does not silently narrow the credential: the caller asked for `start`, and the refusal happens where the
    // decision is (the service), with a code the caller can branch on.
    expect(body.data.scopes).toContain("start");
  });
});
