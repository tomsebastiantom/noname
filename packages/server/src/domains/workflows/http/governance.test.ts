import {
  WORKFLOW_DOCUMENT_ERROR_CODES,
  workflowDocumentDtoSchema,
  workflowRetireResultDtoSchema,
} from "@noname/contracts/workflows";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowDocumentAuditEvent } from "../definition-audit";
import type { WorkflowService } from "../service";
import { definitionRow, runView, workflowView } from "../testing/rows";
import { createWorkflowsRoutes } from "./api";
import {
  projectDocument,
  projectRetireResult,
  projectWorkflow,
  projectWorkflowList,
} from "./projection";

/**
 * RFC-WORKFLOW-005 on the wire: the governance routes, **who** may call them, what a refusal says, and what the platform
 * records when a version's lifecycle changes.
 *
 * The claims the service alone cannot prove:
 *
 * 1. authoring routes use `workflows:draft` and admit humans/agents; publish, retire, start, resume, cancel, events and
 *    token management stay `runtime:define` **and** a human session — an agent identity is refused even when the guard
 *    would hand it the capability, which is the defense-in-depth half of the service's own `mayPerform` gate;
 * 2. a lifecycle refusal keeps its discriminator (`WORKFLOW_RETIRED`, `WORKFLOW_ALREADY_PUBLISHED`) instead of degrading
 *    to `CONFLICT`, because a retired workflow and a conflicting write send an operator to different places (CON-04);
 * 3. draft create/save, publish and retire are **recorded in the evidence chain** with the actor and the version
 *    (RFC-WORKFLOW-005 §D6);
 * 4. the read surface exposes the lifecycle **state** (`status: "archived"`) and nothing beyond the DTO — and answers a
 *    single version by id, so a lifecycle change is observable without scanning the list.
 *
 * D7 (an agent may author a draft) is **delivered**: an agent holding `workflows:draft` may create/save, while publish,
 * retire and start refuse it. The tests cover both sides and the capability the guard was asked for.
 */
const { requireAuthMock, requireActorPermissionMock, requireActorMock } = vi.hoisted(() => ({
  requireAuthMock: vi.fn(),
  requireActorPermissionMock: vi.fn(),
  requireActorMock: vi.fn(),
}));

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedUser: requireAuthMock,
  requireActorPermission: requireActorPermissionMock,
  requireAuthenticatedActor: requireActorMock,
}));

function app(
  service?: WorkflowService,
  lifecycleAudit?: (event: WorkflowDocumentAuditEvent) => void,
) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  routes.route(
    "/api/workflows",
    createWorkflowsRoutes(service, lifecycleAudit ? { lifecycleAudit } : {}),
  );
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

/** The working-draft view a save/publish answers with. */
function draftView() {
  return workflowView({
    versions: [definitionRow({ status: "draft", publishedAt: null })],
  });
}

function service(): WorkflowService {
  return {
    listWorkflows: vi.fn(async () => [workflowView()]),
    listWorkflowPage: vi.fn(async () => ({ items: [workflowView()], nextCursor: null })),
    getWorkflow: vi.fn(async () => workflowView()),
    createWorkflow: vi.fn(async () => ({ ok: true, value: draftView() })),
    saveDraft: vi.fn(async () => ({ ok: true, value: draftView() })),
    publishWorkflow: vi.fn(async () => ({ ok: true, value: workflowView() })),
    retire: vi.fn(async () => ({
      ok: true,
      value: {
        definition: definitionRow({ status: "archived" }),
        callers: { published: 1, names: ["order-caller"] },
      },
    })),
    getDocument: vi.fn(async () => definitionRow()),
    listDocuments: vi.fn(async () => [
      definitionRow(),
      definitionRow({ id: "def-2", version: 2, status: "archived" }),
    ]),
    listRuns: vi.fn(async () => ({ items: [], nextCursor: null })),
    startRun: vi.fn(async () => ({ ok: true, value: runView() })),
    getRun: vi.fn(async () => null),
    resumeRun: vi.fn(async () => ({ ok: false, status: 409, error: "not settled" })),
    cancelRun: vi.fn(async () => ({ ok: false, status: 409, error: "not settled" })),
    deliverEvent: vi.fn(async () => ({ delivered: 0, failed: 0 })),
    backlog: vi.fn(async () => ({ waiting: 0, due: 0, oldestWaitingAt: null, parkedOnChild: 0 })),
  } as unknown as WorkflowService;
}

type TestActor = Record<string, unknown>;

/** Every guard in this file receives the same actor: the permission-enforcing path is covered by the real guard tests. */
function setActor(value: TestActor) {
  requireActorPermissionMock.mockResolvedValue(value);
  requireActorMock.mockResolvedValue(value);
}

function actor(type: "human" | "agent" = "human") {
  setActor(
    type === "human"
      ? {
          type: "human",
          userId: "admin-1",
          userToken: "t",
          permissions: ["runtime:define", "runtime:read", "workflows:draft"],
          verticalPermissions: [],
        }
      : {
          type: "agent",
          agentSlug: "review-agent",
          onBehalfOf: "user-1",
          orgId: "org-1",
          permissions: ["workflows:draft"],
          verticalPermissions: [],
        },
  );
}

function agentActor(permissions: string[], onBehalfOf = "user-1") {
  setActor({
    type: "agent",
    agentSlug: "review-agent",
    onBehalfOf,
    orgId: "org-1",
    permissions,
    verticalPermissions: [],
  });
}

/**
 * An agent whose guard actually enforces the requested capability. Used by the regression test that every writer route
 * refuses the agent even if it somehow held the capability — and that a reader route needs its own key.
 */
function agentActorEnforced(permissions: string[], onBehalfOf = "user-1") {
  const value = {
    type: "agent",
    agentSlug: "review-agent",
    onBehalfOf,
    orgId: "org-1",
    permissions,
    verticalPermissions: [],
  };
  requireActorMock.mockResolvedValue(value);
  requireActorPermissionMock.mockImplementation(async (_c: unknown, permission: string) =>
    permissions.includes(permission)
      ? value
      : new Response(JSON.stringify({ error: "Forbidden", code: "FORBIDDEN" }), {
          status: 403,
        }),
  );
}

describe("the governance routes", () => {
  beforeEach(() => {
    requireAuthMock.mockReset();
    requireAuthMock.mockResolvedValue({ userId: "admin-1", userToken: "t", payload: {} });
    requireActorPermissionMock.mockReset();
    requireActorMock.mockReset();
    actor("human");
  });

  it("retires a version and answers it with the archived lifecycle state and the blast radius", async () => {
    const instance = service();
    const response = await app(instance).request("/api/workflows/wf-1/versions/def-1/retire", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        definition: { id: string; status: string };
        callers: { published: number; names: string[] };
      };
    };
    // The response is contract-parsed on the way out, so this is a `WorkflowRetireResultDto`, not a row.
    const parsed = workflowRetireResultDtoSchema.parse(body.data);
    expect(parsed.definition.status).toBe("archived");
    // The blast radius is part of the answer, not a log line: the operator sees who will re-resolve this callee.
    expect(parsed.callers).toEqual({ published: 1, names: ["order-caller"] });
    expect(instance.retire).toHaveBeenCalledWith(
      "org-1",
      { kind: "human", id: "admin-1" },
      "def-1",
    );
    expect(requireActorPermissionMock).toHaveBeenCalledWith(expect.anything(), "runtime:define");
  });

  it("records a publish and a retire in the evidence chain with the actor and the version", async () => {
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const instance = service();
    const client = app(instance, (event) => {
      recorded.push(event);
    });

    expect((await client.request("/api/workflows/wf-1/publish", { method: "POST" })).status).toBe(
      200,
    );
    expect(
      (await client.request("/api/workflows/wf-1/versions/def-1/retire", { method: "POST" }))
        .status,
    ).toBe(200);

    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({
      orgId: "org-1",
      action: "workflow.definition.published",
      actorId: "admin-1",
      actorKind: "human",
      workflowId: "wf-1",
      definitionId: "def-1",
      workflow: "order-thanks",
      version: 1,
    });
    expect(recorded[1]).toMatchObject({
      workflowId: "wf-1",
      action: "workflow.definition.retired",
      actorKind: "human",
      definitionId: "def-1",
      version: 1,
    });
  });

  it("still answers the state change when the audit sink throws (the act happened)", async () => {
    const instance = service();
    const response = await app(instance, () => {
      throw new Error("evidence service unavailable");
    }).request("/api/workflows/wf-1/publish", { method: "POST" });
    // A publish that succeeded must not be reported as failed because its audit row could not be written.
    expect(response.status).toBe(200);
  });

  it("admits an agent holding workflows:draft to create and save drafts", async () => {
    // D-019: the drafter routes ask the guard for the draft-only key and admit the agent kind. The actor's onBehalfOf is
    // the verified person the agent acts for; it is attribution, not an authority.
    agentActor(["workflows:draft"]);
    const instance = service();

    const authored = await app(instance).request("/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });
    expect(authored.status).toBe(200);
    expect(requireActorPermissionMock).toHaveBeenLastCalledWith(
      expect.anything(),
      "workflows:draft",
    );
    expect(instance.createWorkflow).toHaveBeenCalledWith(
      "org-1",
      { kind: "agent", id: "review-agent", onBehalfOf: "user-1" },
      validDocument,
    );

    const saved = await app(instance).request("/api/workflows/wf-1/draft", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });
    expect(saved.status).toBe(200);
    expect(requireActorPermissionMock).toHaveBeenLastCalledWith(
      expect.anything(),
      "workflows:draft",
    );
    expect(instance.saveDraft).toHaveBeenCalledWith(
      "org-1",
      { kind: "agent", id: "review-agent", onBehalfOf: "user-1" },
      "wf-1",
      validDocument,
    );
  });

  it("refuses an agent identity publish, retire and start", async () => {
    // The writer routes keep `runtime:define` + a human. The guard is mocked to hand the agent the actor (even with
    // runtime:define); the route's human requirement and the service's `mayPerform` are the defense in depth.
    agentActor(["workflows:draft", "runtime:define"]);
    const instance = service();

    const publish = await app(instance).request("/api/workflows/wf-1/publish", {
      method: "POST",
    });
    expect(publish.status).toBe(403);
    expect(instance.publishWorkflow).not.toHaveBeenCalled();
    expect(requireActorPermissionMock).toHaveBeenLastCalledWith(
      expect.anything(),
      "runtime:define",
    );

    const retire = await app(instance).request("/api/workflows/wf-1/versions/def-1/retire", {
      method: "POST",
    });
    expect(retire.status).toBe(403);
    expect(instance.retire).not.toHaveBeenCalled();

    const start = await app(instance).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workflowId: "wf-1" }),
    });
    expect(start.status).toBe(403);
    expect(instance.startRun).not.toHaveBeenCalled();
  });

  it("refuses a workflow seedKey unless the caller is a human holding runtime:define", async () => {
    // `seedKey` is the seeder's idempotency marker (contracts: set only by a seeder). The drafter route admits agents
    // and draft-only humans, so the marker keeps its own accountable gate instead of riding on workflows:draft.
    const instance = service();
    const client = app(instance);
    const request = () =>
      client.request("/api/workflows", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ document: validDocument, seedKey: "welcome-series" }),
      });

    agentActor(["workflows:draft", "runtime:define"]);
    const agentResponse = await request();
    expect(agentResponse.status).toBe(403);
    expect(instance.createWorkflow).not.toHaveBeenCalled();

    setActor({
      type: "human",
      userId: "editor-1",
      userToken: "t",
      permissions: ["workflows:draft"],
      verticalPermissions: [],
    });
    const drafterResponse = await request();
    expect(drafterResponse.status).toBe(403);
    expect(instance.createWorkflow).not.toHaveBeenCalled();

    actor("human");
    const adminResponse = await request();
    expect(adminResponse.status).toBe(200);
    expect(instance.createWorkflow).toHaveBeenCalledWith(
      "org-1",
      { kind: "human", id: "admin-1" },
      validDocument,
      { seedKey: "welcome-series" },
    );
  });

  it("refuses an agent on every other writer route: resume, cancel, events and token management", async () => {
    // These routes share the `writer` mode (`runtime:define` + human). The mock guard lets the agent through the
    // capability check when it lists runtime:define, so the route's human requirement is what stops it; the token
    // read is `reader` and stops because the agent does not hold runtime:read.
    const enqueue = vi
      .spyOn(await import("../event-queue"), "enqueueWorkflowAdvance")
      .mockResolvedValue(undefined);
    try {
      agentActorEnforced(["workflows:draft", "runtime:define"]);
      const instance = service();
      const client = app(instance);
      const json = { "content-type": "application/json" };

      const responses = {
        resume: await client.request("/api/workflows/runs/run-1/resume", { method: "POST" }),
        cancel: await client.request("/api/workflows/runs/run-1/cancel", { method: "POST" }),
        events: await client.request("/api/workflows/events", {
          method: "POST",
          headers: json,
          body: JSON.stringify({ event: "order.paid" }),
        }),
        mint: await client.request("/api/workflows/tokens", {
          method: "POST",
          headers: json,
          body: JSON.stringify({ workflowId: "wf-1" }),
        }),
        listTokens: await client.request("/api/workflows/tokens"),
        revoke: await client.request("/api/workflows/tokens/tok-1", { method: "DELETE" }),
      };
      for (const [name, response] of Object.entries(responses)) {
        expect(response.status, name).toBe(403);
      }
      expect(instance.resumeRun).not.toHaveBeenCalled();
      expect(instance.cancelRun).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    } finally {
      enqueue.mockRestore();
    }
  });

  it("records agent-authored drafts with the agent and the person it acted for", async () => {
    const recorded: WorkflowDocumentAuditEvent[] = [];
    agentActor(["workflows:draft"], "user-1");
    const instance = service();
    const client = app(instance, (event) => {
      recorded.push(event);
    });

    expect(
      (
        await client.request("/api/workflows", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ document: validDocument }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await client.request("/api/workflows/wf-1/draft", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ document: validDocument }),
        })
      ).status,
    ).toBe(200);

    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({
      orgId: "org-1",
      action: "workflow.definition.drafted",
      actorId: "review-agent",
      actorKind: "agent",
      onBehalfOf: "user-1",
      workflowId: "wf-1",
      definitionId: "def-1",
      workflow: "order-thanks",
      version: 1,
    });
    expect(recorded[1]).toMatchObject({
      action: "workflow.definition.draft_saved",
      actorKind: "agent",
      onBehalfOf: "user-1",
    });
  });

  it("lets a workflow drafter read the definition list and one workflow", async () => {
    // The editor has to load what it drafts; the definition read accepts `workflows:draft` without `runtime:read`, and
    // it never uses the run/token read capability.
    agentActor(["workflows:draft"]);
    const instance = service();
    expect((await app(instance).request("/api/workflows")).status).toBe(200);
    expect((await app(instance).request("/api/workflows/wf-1")).status).toBe(200);
    expect(requireActorMock).toHaveBeenCalled();
    expect(requireActorPermissionMock).not.toHaveBeenCalled();
  });

  it("lets a runtime:read session read definitions but refuses a runtime:define-only session", async () => {
    // The capability table and the caller's `definition-reader` mode must agree: reading does not come from the publish
    // key, and publishing does not come from the read key.
    const instance = service();
    setActor({
      type: "human",
      userId: "reader-1",
      userToken: "t",
      permissions: ["runtime:read"],
      verticalPermissions: [],
    });
    expect((await app(instance).request("/api/workflows")).status).toBe(200);
    expect((await app(instance).request("/api/workflows/wf-1")).status).toBe(200);

    setActor({
      type: "human",
      userId: "publisher-1",
      userToken: "t",
      permissions: ["runtime:define"],
      verticalPermissions: [],
    });
    expect((await app(instance).request("/api/workflows")).status).toBe(403);
    expect((await app(instance).request("/api/workflows/wf-1")).status).toBe(403);
  });

  it("refuses a caller without the capability, without calling the service", async () => {
    requireActorPermissionMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Forbidden", code: "FORBIDDEN" }), { status: 403 }),
    );
    const instance = service();
    const response = await app(instance).request("/api/workflows/wf-1/versions/def-1/retire", {
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(instance.retire).not.toHaveBeenCalled();
  });

  it("keeps a retire refusal's code instead of degrading it to CONFLICT", async () => {
    const instance = service();
    (instance.retire as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: WORKFLOW_DOCUMENT_ERROR_CODES.retired,
      error: 'Version 1 of "order-thanks" is already retired',
    });

    const response = await app(instance).request("/api/workflows/wf-1/versions/def-1/retire", {
      method: "POST",
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; code: string };
    expect(body.code).toBe(WORKFLOW_DOCUMENT_ERROR_CODES.retired);
    expect(body.error).toContain("already retired");
  });

  it("keeps a publish refusal's code through the shared failure responder", async () => {
    const instance = service();
    (instance.publishWorkflow as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: WORKFLOW_DOCUMENT_ERROR_CODES.alreadyPublished,
      error: 'Version 1 of "order-thanks" is already published',
    });

    const response = await app(instance).request("/api/workflows/wf-1/publish", {
      method: "POST",
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe(WORKFLOW_DOCUMENT_ERROR_CODES.alreadyPublished);
  });

  it("answers a retired-workflow start with 409 and its code", async () => {
    const instance = service();
    (instance.startRun as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: WORKFLOW_DOCUMENT_ERROR_CODES.retired,
      error: 'Workflow "order-thanks" was retired at version 2',
    });

    const response = await app(instance).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workflowId: "wf-1" }),
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe(WORKFLOW_DOCUMENT_ERROR_CODES.retired);
  });

  it("reads one workflow by id — the observable answer to a lifecycle change", async () => {
    const instance = service();
    const view = workflowView({
      versions: [definitionRow(), definitionRow({ id: "def-2", version: 2, status: "archived" })],
    });
    (instance.getWorkflow as ReturnType<typeof vi.fn>).mockResolvedValueOnce(view);
    const response = await app(instance).request("/api/workflows/wf-1");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { id: string; versions: { status: string }[] };
    };
    expect(body.data.id).toBe("wf-1");
    expect(body.data.versions.map((version) => version.status)).toEqual(["published", "archived"]);
    expect(instance.getWorkflow).toHaveBeenCalledWith("org-1", "wf-1");

    // Unknown id is the route's own 404, in the coded envelope.
    (instance.getWorkflow as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    const missing = await app(instance).request("/api/workflows/nope");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { code: string }).code).toBe("NOT_FOUND");
  });

  it("publishes the lifecycle state on the workflow read, and nothing beyond the DTO", async () => {
    const instance = service();
    const response = await app(instance).request("/api/workflows");
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      data: { items: { versions: { status: string }[] }[]; nextCursor: string | null };
    };
    expect(body.data.items[0]?.versions.map((version) => version.status)).toEqual(["published"]);
    expect(body.data.nextCursor).toBeNull();

    // "Without engine internals" is checked as a key set, not by eye: the projection's keys are exactly the contract's.
    const projected = projectDocument(definitionRow({ status: "archived" }));
    const dtoKeys = Object.keys(workflowDocumentDtoSchema.shape).sort();
    expect(Object.keys(projected).sort()).toEqual(dtoKeys);
    expect(
      Object.keys(
        projectWorkflowList({ items: [workflowView()], nextCursor: null }).items[0] ?? {},
      ).sort(),
    ).toEqual(Object.keys(workflowView()).sort());
    expect(Object.keys(projectWorkflow(workflowView())).sort()).toEqual(
      Object.keys(workflowView()).sort(),
    );
    // And the retirement result has no extra surface beyond its own DTO.
    const retire = projectRetireResult({
      definition: definitionRow({ status: "archived" }),
      callers: { published: 0, names: [] },
    });
    expect(Object.keys(retire).sort()).toEqual(
      Object.keys(workflowRetireResultDtoSchema.shape).sort(),
    );
  });
});
