import { workflowDefinitionDtoSchema } from "@noname/contracts/workflows";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowService } from "../service";
import { definitionRow, runView } from "../testing/rows";
import { createWorkflowsRoutes } from "./api";
import { projectDefinition, projectDefinitions } from "./projection";

/**
 * RFC-WORKFLOW-005 on the wire: the governance routes, **who** may call them, and what a refusal says.
 *
 * Three claims, each of which the RFC makes and the service alone cannot prove:
 *
 * 1. retire/publish are `machines:define` **and** a human session; authoring a draft is `machines:define` and may be an
 *    agent (EPIC-WORKFLOW-ENGINE 005 "agent drafts");
 * 2. a lifecycle refusal keeps its discriminator (`WORKFLOW_RETIRED`) instead of degrading to `CONFLICT`, because a
 *    retired workflow and a conflicting write send an operator to different places (CON-04);
 * 3. the definition read exposes the lifecycle **state** (`status: "archived"`) and nothing else — the DTO's own key
 *    set, so a retirement is legible without publishing engine columns.
 */
const { requireAuthMock, requireActorPermissionMock } = vi.hoisted(() => ({
  requireAuthMock: vi.fn(),
  requireActorPermissionMock: vi.fn(),
}));

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedUser: requireAuthMock,
  requireActorPermission: requireActorPermissionMock,
}));

function app(service?: WorkflowService) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  routes.route("/api/workflows", createWorkflowsRoutes(service));
  return routes;
}

const validDocument = {
  name: "order-thanks",
  trigger: { event: "order.paid" },
  steps: [
    { id: "wait", kind: "wait", params: { days: 2 } },
    { id: "ask", kind: "send", params: { trigger: "review.request", channel: "email" } },
  ],
};

function service(): WorkflowService {
  return {
    createDraft: vi.fn(async () => ({
      ok: true,
      value: definitionRow({ status: "draft", publishedAt: null }),
    })),
    publish: vi.fn(async () => ({ ok: true, value: definitionRow() })),
    retire: vi.fn(async () => ({
      ok: true,
      value: definitionRow({ status: "archived" }),
    })),
    listDefinitions: vi.fn(async () => [
      definitionRow(),
      definitionRow({ id: "def-2", version: 2, status: "archived" }),
    ]),
    listRuns: vi.fn(async () => ({ runs: [], total: 0 })),
    startRun: vi.fn(async () => ({ ok: true, value: runView() })),
    getRun: vi.fn(async () => null),
    resumeRun: vi.fn(async () => ({ ok: false, status: 409, error: "not settled" })),
    cancelRun: vi.fn(async () => ({ ok: false, status: 409, error: "not settled" })),
    deliverEvent: vi.fn(async () => ({ delivered: 0, failed: 0 })),
    backlog: vi.fn(async () => ({ waiting: 0, due: 0, oldestWaitingAt: null, parkedOnChild: 0 })),
  } as unknown as WorkflowService;
}

function humanActor(type: "human" | "agent" = "human") {
  requireActorPermissionMock.mockResolvedValue(
    type === "human"
      ? {
          type: "human",
          userId: "admin-1",
          userToken: "t",
          permissions: ["machines:define", "machines:read"],
          verticalPermissions: [],
        }
      : {
          type: "agent",
          agentSlug: "agent-1",
          orgId: "org-1",
          permissions: ["machines:define"],
          verticalPermissions: [],
        },
  );
}

describe("the governance routes", () => {
  beforeEach(() => {
    requireAuthMock.mockReset();
    requireAuthMock.mockResolvedValue({ userId: "admin-1", userToken: "t", payload: {} });
    requireActorPermissionMock.mockReset();
    humanActor("human");
  });

  it("retires a version and answers the definition with its archived lifecycle state", async () => {
    const instance = service();
    const response = await app(instance).request("/api/workflows/definitions/def-1/retire", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { status: string } };
    // The contract parse ran on the way out (`answer`), so this payload is a `WorkflowDefinitionDto`, not a row.
    expect(workflowDefinitionDtoSchema.parse(body.data).status).toBe("archived");
    expect(instance.retire).toHaveBeenCalledWith("org-1", "admin-1", "def-1");
    // Retiring needs the lifecycle capability, exactly as publishing does.
    expect(requireActorPermissionMock).toHaveBeenCalledWith(expect.anything(), "machines:define");
  });

  it("refuses a retire for a caller without the capability, without calling the service", async () => {
    requireActorPermissionMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Forbidden", code: "FORBIDDEN" }), { status: 403 }),
    );
    const instance = service();
    const response = await app(instance).request("/api/workflows/definitions/def-1/retire", {
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(instance.retire).not.toHaveBeenCalled();
  });

  it("lets an agent author a draft, and refuses it the lifecycle transitions", async () => {
    humanActor("agent");
    const instance = service();

    const authored = await app(instance).request("/api/workflows/definitions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });
    expect(authored.status).toBe(200);
    expect(instance.createDraft).toHaveBeenCalled();

    const publish = await app(instance).request("/api/workflows/definitions/def-1/publish", {
      method: "POST",
    });
    expect(publish.status).toBe(403);
    expect(instance.publish).not.toHaveBeenCalled();

    const retire = await app(instance).request("/api/workflows/definitions/def-1/retire", {
      method: "POST",
    });
    expect(retire.status).toBe(403);
    expect(instance.retire).not.toHaveBeenCalled();
  });

  it("keeps a lifecycle refusal's code instead of degrading it to CONFLICT", async () => {
    const instance = service();
    (instance.retire as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: "WORKFLOW_RETIRED",
      error: 'Version 1 of "order-thanks" is already retired',
    });

    const response = await app(instance).request("/api/workflows/definitions/def-1/retire", {
      method: "POST",
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; code: string };
    expect(body.code).toBe("WORKFLOW_RETIRED");
    expect(body.error).toContain("already retired");
  });

  it("answers a retired-workflow start with 409 and its code", async () => {
    const instance = service();
    (instance.startRun as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: "WORKFLOW_RETIRED",
      error: 'Workflow "order-thanks" was retired at version 2',
    });

    const response = await app(instance).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "order-thanks" }),
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("WORKFLOW_RETIRED");
  });

  it("publishes the lifecycle state on the definition read, and nothing beyond the DTO", async () => {
    const instance = service();
    const response = await app(instance).request("/api/workflows/definitions");
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      data: { definitions: { status: string }[] };
    };
    expect(body.data.definitions.map((definition) => definition.status)).toEqual([
      "published",
      "archived",
    ]);

    // "Without engine internals" is checked as a key set, not by eye: the projection's keys are exactly the contract's.
    const projected = projectDefinition(definitionRow({ status: "archived" }));
    const dtoKeys = Object.keys(workflowDefinitionDtoSchema.shape).sort();
    expect(Object.keys(projected).sort()).toEqual(dtoKeys);
    expect(Object.keys(projectDefinitions([definitionRow()]).definitions[0] ?? {}).sort()).toEqual(
      dtoKeys,
    );
  });
});
