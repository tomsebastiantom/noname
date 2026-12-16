import { describe, expect, it, vi } from "vitest";
import {
  createEvidenceWorkflowDocumentAudit,
  type WorkflowDocumentAuditEvent,
} from "./definition-audit";
import { createMemoryWorkflowStore } from "./memory-store";
import type {
  StateMachineRetirementBlastRadius,
  StateMachineRetirementBlastRadiusPort,
  WorkflowRunnerPorts,
} from "./ports";
import { createWorkflowTestService } from "./testing/author";

/**
 * Round 2, **P1-3** — a retirement must answer what it strands, not only what calls it.
 *
 * Under the cutover's one-run-per-transition, archiving a version means every future transition of an instance pinned to the
 * state machine version that document serves is refused — and `publishedCallersOf` counts only *workflow* callers, so before this
 * the operator saw nothing. The answer is:
 *
 * - `stateMachineInstances: [...]` when the runtime port is wired (counted from live instances, terminal states excluded);
 * - `stateMachineInstances: null` when it is not — "not measured" is not "nothing affected", and an operator acts differently;
 * - computed **before** the CAS, so a read failure cannot leave a retired version nobody answered for;
 * - recorded in the evidence chain (the definition audit), which is where a blast radius is read.
 */

const ORG = "org-1";
const ACTOR = { kind: "human" as const, id: "admin-1" };
const T0 = new Date("2026-12-08T12:00:00.000Z");

const document = {
  name: "cart-paid",
  trigger: { event: "cart.paid" },
  steps: [
    { id: "notify", kind: "send", params: { trigger: "order.paid" } },
    { id: "done", kind: "end", params: {} },
  ],
};

function ports(): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

function blastRadius(
  entries: StateMachineRetirementBlastRadius[],
): StateMachineRetirementBlastRadiusPort & { calls: Array<[string, string, number]> } {
  const calls: Array<[string, string, number]> = [];
  return {
    calls,
    async forWorkflowVersion(orgId, name, version) {
      calls.push([orgId, name, version]);
      return entries;
    },
  };
}

async function published(service: ReturnType<typeof createWorkflowService>) {
  const created = await service.createWorkflow(ORG, ACTOR, document);
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  const publish = await service.publish(ORG, ACTOR, created.value.versions[0]!.id);
  if (!publish.ok) throw new Error(publish.error);
  return publish.value;
}

describe("a retirement answers its aggregate-instance blast radius (P1-3)", () => {
  it("carries the state machine versions the document serves and their live instance counts", async () => {
    const store = createMemoryWorkflowStore();
    const port = blastRadius([
      {
        stateMachine: "cart",
        typeVersion: 1,
        documentName: "cart-paid",
        workflowVersion: 1,
        instances: 42,
      },
    ]);
    const service = createWorkflowTestService({
      store,
      ports: ports(),
      now: () => T0,
      stateMachineInstances: port,
    });
    const version = await published(service);

    const result = await service.retire(ORG, ACTOR, version.id);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The count is asked for the *published* version's document, so the mapping is the one that will actually run.
    // The blast radius is looked up by workflow id (the document name is no longer an identity).
    expect(port.calls).toEqual([[ORG, version.workflowId, version.version]]);
    expect(result.value.stateMachineInstances).toEqual([
      {
        stateMachine: "cart",
        typeVersion: 1,
        documentName: "cart-paid",
        workflowVersion: version.version,
        instances: 42,
      },
    ]);
  });

  it("says `null` — not `[]` — when composition did not wire the runtime port", async () => {
    const store = createMemoryWorkflowStore();
    const service = createWorkflowTestService({ store, ports: ports(), now: () => T0 });
    const version = await published(service);

    const result = await service.retire(ORG, ACTOR, version.id);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // "Not measured" and "nothing affected" are different answers; collapsing them is how a blast radius becomes a lie.
    expect(result.value.stateMachineInstances).toBeNull();
  });

  it("still retires when the blast-radius read fails — another domain's read has no veto (round 3, P1-1)", async () => {
    const store = createMemoryWorkflowStore();
    const service = createWorkflowTestService({
      store,
      ports: ports(),
      now: () => T0,
      stateMachineInstances: {
        async forWorkflowVersion() {
          throw new Error("runtime tables unreachable");
        },
      },
    });
    const version = await published(service);

    const result = await service.retire(ORG, ACTOR, version.id);

    // RFC-005 §D3b chose "retire anyway, answer the blast radius": an emergency retire must not be vetoed by a read of the
    // runtime tables. The answer says `null` — not measured — and the retirement happened.
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stateMachineInstances).toBeNull();
    expect((await service.getDocument(ORG, version.id))?.status).toBe("archived");
  });

  it("answers `null` when the port reports its own measurement as partial (round 3, P1-2)", async () => {
    const store = createMemoryWorkflowStore();
    const service = createWorkflowTestService({
      store,
      ports: ports(),
      now: () => T0,
      // A truncated version read or a refused definition makes the port answer `null`; the service must pass that through
      // rather than turn it into "nothing affected".
      stateMachineInstances: {
        async forWorkflowVersion() {
          return null;
        },
      },
    });
    const version = await published(service);

    const result = await service.retire(ORG, ACTOR, version.id);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stateMachineInstances).toBeNull();
  });

  it("keeps the veto where it belongs: the workflow store's own reads still refuse before the CAS", async () => {
    const store = createMemoryWorkflowStore();
    const service = createWorkflowTestService({ store, ports: ports(), now: () => T0 });
    const version = await published(service);
    // The retirement's *subject* is this domain's data; a failed read there means no unanswered retirement (the round-1
    // comment on `callers`), so it keeps the veto the runtime read lost.
    const failing = createWorkflowTestService({
      store: {
        ...store,
        async listDocuments() {
          throw new Error("workflow definitions unreachable");
        },
      },
      ports: ports(),
      now: () => T0,
    });

    await expect(failing.retire(ORG, ACTOR, version.id)).rejects.toThrow(
      "workflow definitions unreachable",
    );
    expect((await service.getDocument(ORG, version.id))?.status).toBe("published");
  });
});

describe("the blast radius reaches the evidence chain (P1-3)", () => {
  function auditEvent(
    overrides: Partial<WorkflowDocumentAuditEvent> = {},
  ): WorkflowDocumentAuditEvent {
    return {
      orgId: ORG,
      action: "workflow.definition.retired",
      actorId: "admin-1",
      actorKind: "human",
      definitionId: "definition-1",
      workflow: "cart-paid",
      version: 1,
      ...overrides,
    };
  }

  it("records the state machine versions and counts in the audit metadata", async () => {
    const write = vi.fn(async () => undefined);
    const audit = createEvidenceWorkflowDocumentAudit(write);

    await audit(
      auditEvent({
        stateMachineInstances: [
          {
            stateMachine: "cart",
            typeVersion: 1,
            documentName: "cart-paid",
            workflowVersion: 1,
            instances: 7,
          },
        ],
      }),
    );

    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "workflow.definition.retired",
        subjectType: "workflow_definition",
        metadata: expect.objectContaining({
          stateMachineInstances: [
            expect.objectContaining({ stateMachine: "cart", typeVersion: 1, instances: 7 }),
          ],
        }),
      }),
    );
  });

  it("distinguishes 'not measured' from 'not asked'", async () => {
    const written: Array<Record<string, unknown>> = [];
    const audit = createEvidenceWorkflowDocumentAudit(async (input) => {
      written.push((input.metadata ?? {}) as Record<string, unknown>);
    });

    await audit(auditEvent({ stateMachineInstances: null }));
    await audit(auditEvent());

    expect(written[0]).toHaveProperty("stateMachineInstances", "not-measured");
    expect(written[1]).not.toHaveProperty("stateMachineInstances");
  });
});
