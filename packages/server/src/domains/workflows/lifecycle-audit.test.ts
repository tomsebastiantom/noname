import { beforeEach, describe, expect, it, vi } from "vitest";
import { runWithRequestContext } from "../../kernel/http/request-context";
import {
  createEvidenceWorkflowDocumentAudit,
  type WorkflowDocumentAuditEvent,
} from "./definition-audit";
import type { WorkflowActor } from "./lifecycle";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts } from "./ports";
import { createWorkflowService } from "./service";

const { noteSwallowedMock } = vi.hoisted(() => ({ noteSwallowedMock: vi.fn() }));

vi.mock("../../platform/swallowed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/swallowed")>();
  return { ...actual, noteSwallowed: noteSwallowedMock };
});

/**
 * L107 — lifecycle audit at the **service authority**.
 *
 * The service, not the HTTP route, emits one evidence row per successful definition act (create/save/publish/retire)
 * for every authoring channel. These tests pin the fields an operator needs (actor, onBehalfOf, workflow/version,
 * ambient request id), prove refusals emit nothing and a failing sink is counted without failing the act, and cover the
 * generated compile/apply family. The HTTP duplicate regression is in `http/lifecycle-audit.test.ts`, the runtime
 * publish path in `domains/runtime/http/routes/publish.test.ts`.
 */
const ORG = "org-1";
const HUMAN: WorkflowActor = { kind: "human", id: "admin-1" };
const AGENT: WorkflowActor = { kind: "agent", id: "review-agent", onBehalfOf: "user-1" };
const T0 = new Date("2026-12-26T12:00:00.000Z");
const SOURCE = { stateMachine: "cart", stateMachineVersion: 2, event: "cart.paid" };

function ports(): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

const document = (name: string) => ({
  name,
  trigger: { event: "order.paid" },
  steps: [{ id: "done", kind: "end", params: {} }],
});

function setup(documentAudit?: (event: WorkflowDocumentAuditEvent) => void | Promise<void>) {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowService({
    store,
    ports: ports(),
    now: () => T0,
    ...(documentAudit ? { documentAudit } : {}),
  });
  return { store, service };
}

function draftOf(view: {
  id: string;
  versions: { id: string; version: number; status: string }[];
}) {
  const draft = view.versions.find((version) => version.status === "draft");
  if (!draft) throw new Error("expected a working draft");
  return draft;
}

describe("workflow lifecycle audit at the service", () => {
  beforeEach(() => {
    noteSwallowedMock.mockReset();
  });

  it("records one row for every successful human act with actor, version and ambient request id", async () => {
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const { service } = setup((event) => {
      recorded.push(event);
    });
    let workflowId = "";
    let definitionId = "";

    await runWithRequestContext("req-lifecycle-1", async () => {
      const created = await service.createWorkflow(ORG, HUMAN, document("linear"));
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      workflowId = created.value.id;
      const draft = draftOf(created.value);
      definitionId = draft.id;
      const saved = await service.saveDraft(ORG, HUMAN, created.value.id, document("linear-v2"));
      expect(saved.ok).toBe(true);
      const published = await service.publish(ORG, HUMAN, draft.id);
      expect(published.ok).toBe(true);
      const retired = await service.retire(ORG, HUMAN, draft.id);
      expect(retired.ok).toBe(true);
    });

    expect(recorded.map((event) => event.action)).toEqual([
      "workflow.definition.drafted",
      "workflow.definition.draft_saved",
      "workflow.definition.published",
      "workflow.definition.retired",
    ]);
    for (const event of recorded) {
      expect(event).toMatchObject({
        orgId: ORG,
        actorId: "admin-1",
        actorKind: "human",
        workflowId,
        definitionId,
        workflow: expect.any(String),
        version: 1,
        requestId: "req-lifecycle-1",
      });
      expect(event.source).toBeUndefined();
    }
  });

  it("records an agent's draft with the agent identity and the person it acted for", async () => {
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const { service } = setup((event) => {
      recorded.push(event);
    });

    const created = await service.createWorkflow(ORG, AGENT, document("agent-draft"));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const saved = await service.saveDraft(ORG, AGENT, created.value.id, document("agent-draft"));
    expect(saved.ok).toBe(true);

    expect(recorded.map((event) => event.action)).toEqual([
      "workflow.definition.drafted",
      "workflow.definition.draft_saved",
    ]);
    for (const event of recorded) {
      expect(event).toMatchObject({
        actorId: "review-agent",
        actorKind: "agent",
        onBehalfOf: "user-1",
        workflowId: created.value.id,
      });
    }
  });

  it("emits nothing for a refused act", async () => {
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const { service } = setup((event) => {
      recorded.push(event);
    });

    const invalid = await service.createWorkflow(ORG, HUMAN, {
      name: "bad",
      trigger: { event: "order.paid" },
      steps: [{ id: "x", kind: "sned", params: {} }],
    });
    expect(invalid.ok).toBe(false);
    expect(recorded).toHaveLength(0);

    const created = await service.createWorkflow(ORG, HUMAN, document("refusals"));
    if (!created.ok) throw new Error("expected a draft");
    const draft = draftOf(created.value);
    expect(recorded).toHaveLength(1);

    const agentPublish = await service.publish(ORG, AGENT, draft.id);
    expect(agentPublish).toMatchObject({ ok: false, status: 403 });
    const agentRetire = await service.retire(ORG, AGENT, draft.id);
    expect(agentRetire).toMatchObject({ ok: false, status: 403 });
    expect(recorded).toHaveLength(1);

    expect((await service.publish(ORG, HUMAN, draft.id)).ok).toBe(true);
    expect((await service.publish(ORG, HUMAN, draft.id)).ok).toBe(false);
    expect((await service.retire(ORG, HUMAN, draft.id)).ok).toBe(true);
    expect((await service.retire(ORG, HUMAN, draft.id)).ok).toBe(false);
    expect(recorded.map((event) => event.action)).toEqual([
      "workflow.definition.drafted",
      "workflow.definition.published",
      "workflow.definition.retired",
    ]);
  });

  it("publishes once through publishWorkflow (no double emission)", async () => {
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const { service } = setup((event) => {
      recorded.push(event);
    });

    const created = await service.createWorkflow(ORG, HUMAN, document("single-publish"));
    if (!created.ok) throw new Error("expected a draft");
    const published = await service.publishWorkflow(ORG, HUMAN, created.value.id);
    expect(published.ok).toBe(true);

    expect(recorded.map((event) => event.action)).toEqual([
      "workflow.definition.drafted",
      "workflow.definition.published",
    ]);
  });

  it("audits generated create/save/publish/retire and carries the compiled source marker", async () => {
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const { service } = setup((event) => {
      recorded.push(event);
    });

    const created = await service.createGeneratedWorkflow(
      ORG,
      HUMAN,
      document("cart-paid"),
      SOURCE,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const draft = draftOf(created.value);
    const saved = await service.saveGeneratedDraft(
      ORG,
      HUMAN,
      created.value.id,
      document("cart-paid"),
      SOURCE,
    );
    expect(saved.ok).toBe(true);
    const published = await service.publish(ORG, HUMAN, draft.id, { source: SOURCE });
    expect(published.ok).toBe(true);
    const retired = await service.retire(ORG, HUMAN, draft.id);
    expect(retired.ok).toBe(true);

    expect(recorded.map((event) => event.action)).toEqual([
      "workflow.definition.drafted",
      "workflow.definition.draft_saved",
      "workflow.definition.published",
      "workflow.definition.retired",
    ]);
    for (const event of recorded) {
      expect(event).toMatchObject({
        orgId: ORG,
        actorId: "admin-1",
        workflowId: created.value.id,
        definitionId: draft.id,
        workflow: "cart-paid",
        version: 1,
        source: SOURCE,
      });
    }
  });

  it("swallows and counts a failing sink without failing the act", async () => {
    const failure = new Error("evidence service unavailable");
    const { service } = setup(() => {
      throw failure;
    });

    const created = await service.createWorkflow(ORG, HUMAN, document("sink-throws"));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const draft = draftOf(created.value);
    expect((await service.publish(ORG, HUMAN, draft.id)).ok).toBe(true);
    expect((await service.retire(ORG, HUMAN, draft.id)).ok).toBe(true);

    expect(noteSwallowedMock).toHaveBeenCalledTimes(3);
    for (const call of noteSwallowedMock.mock.calls) {
      expect(call[0]).toBe("workflows.definition.audit");
      expect(call[1]).toBe(failure);
    }
  });

  it("persists workflowId and generated source in the evidence metadata", async () => {
    const written: Array<Record<string, unknown>> = [];
    const audit = createEvidenceWorkflowDocumentAudit(async (input) => {
      written.push((input.metadata ?? {}) as Record<string, unknown>);
    });

    await audit({
      orgId: ORG,
      action: "workflow.definition.published",
      actorId: "admin-1",
      actorKind: "human",
      workflowId: "wf-1",
      definitionId: "def-1",
      workflow: "cart-paid",
      version: 2,
      source: SOURCE,
    });

    expect(written).toEqual([
      expect.objectContaining({
        workflowId: "wf-1",
        source: SOURCE,
      }),
    ]);
  });

  it("warns at production service construction when the sink is missing, and not when it is wired", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("NODE_ENV", "production");
    try {
      setup();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("workflows.definition.audit.missing");

      warn.mockClear();
      setup(() => undefined);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
