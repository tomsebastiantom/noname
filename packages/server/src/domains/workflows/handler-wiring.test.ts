import { PERMISSIONS } from "@noname/auth";
import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce";
import { describe, expect, it, vi } from "vitest";
import type { HandlerRunInput, HandlerRunTree, RunRefRow } from "../run-tree";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts } from "./ports";
import { createWorkflowTestService } from "./testing/author";

const ORG = "org-1";
const ACTOR = { kind: "human" as const, id: "admin-1" };
const T0 = new Date("2026-12-19T12:00:00.000Z");

function ports(): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

function recordingRunTree(created: HandlerRunInput[]): HandlerRunTree {
  return {
    async create(input) {
      created.push(input);
      return {} as RunRefRow;
    },
  };
}

const linear = {
  name: "linear",
  trigger: { event: "order.paid" },
  steps: [
    { id: "send", kind: "send", params: { trigger: "review.request" } },
    { id: "done", kind: "end", params: {} },
  ],
};

async function publish(service: ReturnType<typeof createWorkflowTestService>, document: unknown) {
  const created = await service.createWorkflow(ORG, ACTOR, document);
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  const draft = created.value.versions.find((version) => version.status === "draft");
  if (!draft) throw new Error("created workflow has no working draft");
  const published = await service.publish(ORG, ACTOR, draft.id);
  if (!published.ok) throw new Error(published.error);
}

const permissions = [PERMISSIONS.RUNTIME_READ, COMMERCE_PERMISSION_KEYS.ORDERS_VIEW];

describe("workflow start run-tree wiring (AR-B1)", () => {
  it("creates the root run ref with the real actor, permissions and channel before the run", async () => {
    const store = createMemoryWorkflowStore();
    const created: HandlerRunInput[] = [];
    let runIdSeenByTree: string | undefined;
    const service = createWorkflowTestService({
      store,
      ports: ports(),
      now: () => T0,
      runTree: {
        async create(input) {
          created.push(input);
          runIdSeenByTree = input.runId;
          return {} as RunRefRow;
        },
      },
    });
    await publish(service, linear);

    const started = await service.startRun(
      ORG,
      ACTOR,
      {
        workflowId: (await service.listWorkflows(ORG))[0]?.id ?? "",
        input: { to: "buyer@example.com" },
      },
      permissions,
    );

    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      orgId: ORG,
      runId: started.value.run.id,
      kind: "workflow",
      parentRunId: null,
      actor: { userId: ACTOR.id, channel: "internal" },
      permissions,
      agentType: null,
      registeredAgentId: null,
    });
    expect(runIdSeenByTree).toBe(started.value.run.id);
  });

  it("creates a nested child run ref under the parent and inherits its recorded permissions", async () => {
    const store = createMemoryWorkflowStore();
    const created: HandlerRunInput[] = [];
    const service = createWorkflowTestService({
      store,
      ports: ports(),
      now: () => T0,
      runTree: recordingRunTree(created),
    });
    await publish(service, {
      name: "child-flow",
      trigger: { event: "order.paid" },
      steps: [{ id: "done", kind: "end", params: {} }],
    });
    await publish(service, {
      name: "parent-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { name: "child-flow" } },
        { id: "done", kind: "end", params: {} },
      ],
    });

    const started = await service.startRun(
      ORG,
      ACTOR,
      {
        workflowId:
          (await service.listWorkflows(ORG)).find((w) => w.name === "parent-flow")?.id ?? "",
      },
      permissions,
    );

    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(created).toHaveLength(2);
    expect(created[1]).toMatchObject({
      orgId: ORG,
      kind: "workflow",
      parentRunId: started.value.run.id,
      actor: { channel: "internal" },
      permissions,
      agentType: null,
      registeredAgentId: null,
    });
    expect(created[1]?.runId).not.toBe(created[0]?.runId);
    expect(await store.getRun(ORG, created[1]?.runId ?? "")).not.toBeNull();
  });

  it("creates no workflow run when the run-tree authority refuses the root", async () => {
    const store = createMemoryWorkflowStore();
    const service = createWorkflowTestService({
      store,
      ports: ports(),
      now: () => T0,
      runTree: {
        async create() {
          throw new Error("authority derivation refused the root");
        },
      },
    });
    await publish(service, linear);
    const workflowId = (await service.listWorkflows(ORG))[0]?.id ?? "";

    await expect(service.startRun(ORG, ACTOR, { workflowId }, permissions)).rejects.toThrow(
      "authority derivation refused the root",
    );
    expect(await store.listRuns(ORG, {}, { limit: 10, position: null })).toHaveLength(0);
  });

  it("refuses a nested child when its run tree cannot be created and leaves no child row", async () => {
    const store = createMemoryWorkflowStore();
    let rootCreated = false;
    const service = createWorkflowTestService({
      store,
      ports: ports(),
      now: () => T0,
      runTree: {
        async create(input) {
          if (!input.parentRunId && !rootCreated) {
            rootCreated = true;
            return {} as RunRefRow;
          }
          throw new Error("Parent run has no authority snapshot; refusing a child (fail closed)");
        },
      },
    });
    await publish(service, {
      name: "child-flow",
      trigger: { event: "order.paid" },
      steps: [{ id: "done", kind: "end", params: {} }],
    });
    await publish(service, {
      name: "parent-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { name: "child-flow" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const parentId = (await service.listWorkflows(ORG)).find((w) => w.name === "parent-flow")?.id;

    const started = await service.startRun(ORG, ACTOR, { workflowId: parentId ?? "" }, permissions);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const runs = await store.listRuns(ORG, {}, { limit: 10, position: null });
    // Only the parent run row exists; the refused child was never inserted.
    expect(runs.map((run) => run.id)).toEqual([started.value.run.id]);
  });
});
