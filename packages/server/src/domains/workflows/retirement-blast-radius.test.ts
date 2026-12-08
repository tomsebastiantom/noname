import { describe, expect, it, vi } from "vitest";
import {
  createEvidenceWorkflowDefinitionAudit,
  type WorkflowDefinitionAuditEvent,
} from "./definition-audit";
import { createMemoryWorkflowStore } from "./memory-store";
import type {
  MachineRetirementBlastRadius,
  MachineRetirementBlastRadiusPort,
  WorkflowRunnerPorts,
} from "./ports";
import { createWorkflowService } from "./service";

/**
 * Round 2, **P1-3** — a retirement must answer what it strands, not only what calls it.
 *
 * Under the cutover's one-run-per-transition, archiving a version means every future transition of an instance pinned to the
 * machine version that document serves is refused — and `publishedCallersOf` counts only *workflow* callers, so before this
 * the operator saw nothing. The answer is:
 *
 * - `machineInstances: [...]` when the machines port is wired (counted from live instances, terminal states excluded);
 * - `machineInstances: null` when it is not — "not measured" is not "nothing affected", and an operator acts differently;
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
  entries: MachineRetirementBlastRadius[],
): MachineRetirementBlastRadiusPort & { calls: Array<[string, string, number]> } {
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
  const draft = await service.createDraft(ORG, ACTOR, document);
  if (!draft.ok) throw new Error(JSON.stringify(draft.issues));
  const publish = await service.publish(ORG, ACTOR, draft.value.id);
  if (!publish.ok) throw new Error(publish.error);
  return publish.value;
}

describe("a retirement answers its machine-instance blast radius (P1-3)", () => {
  it("carries the machine versions the document serves and their live instance counts", async () => {
    const store = createMemoryWorkflowStore();
    const port = blastRadius([
      {
        machine: "cart",
        machineVersion: 1,
        documentName: "cart-paid",
        workflowVersion: 1,
        instances: 42,
      },
    ]);
    const service = createWorkflowService({
      store,
      ports: ports(),
      now: () => T0,
      machineInstances: port,
    });
    const version = await published(service);

    const result = await service.retire(ORG, ACTOR, version.id);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The count is asked for the *published* version's document, so the mapping is the one that will actually run.
    expect(port.calls).toEqual([[ORG, "cart-paid", version.version]]);
    expect(result.value.machineInstances).toEqual([
      {
        machine: "cart",
        machineVersion: 1,
        documentName: "cart-paid",
        workflowVersion: version.version,
        instances: 42,
      },
    ]);
  });

  it("says `null` — not `[]` — when composition did not wire the machines port", async () => {
    const store = createMemoryWorkflowStore();
    const service = createWorkflowService({ store, ports: ports(), now: () => T0 });
    const version = await published(service);

    const result = await service.retire(ORG, ACTOR, version.id);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // "Not measured" and "nothing affected" are different answers; collapsing them is how a blast radius becomes a lie.
    expect(result.value.machineInstances).toBeNull();
  });

  it("refuses before the CAS when the blast-radius read fails, so nothing is retired unanswered", async () => {
    const store = createMemoryWorkflowStore();
    const service = createWorkflowService({
      store,
      ports: ports(),
      now: () => T0,
      machineInstances: {
        async forWorkflowVersion() {
          throw new Error("machines tables unreachable");
        },
      },
    });
    const version = await published(service);

    await expect(service.retire(ORG, ACTOR, version.id)).rejects.toThrow(
      "machines tables unreachable",
    );
    // Still startable: the fail-safe direction is "not retired", which a retry can answer.
    const reread = await service.getDefinition(ORG, version.id);
    expect(reread?.status).toBe("published");
    const start = await service.startRun(
      ORG,
      ACTOR,
      { name: "cart-paid", input: { to: "a@b.c" } },
      [],
    );
    expect(start.ok).toBe(true);
  });
});

describe("the blast radius reaches the evidence chain (P1-3)", () => {
  function auditEvent(
    overrides: Partial<WorkflowDefinitionAuditEvent> = {},
  ): WorkflowDefinitionAuditEvent {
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

  it("records the machine versions and counts in the audit metadata", async () => {
    const write = vi.fn(async () => undefined);
    const audit = createEvidenceWorkflowDefinitionAudit(write);

    await audit(
      auditEvent({
        machineInstances: [
          {
            machine: "cart",
            machineVersion: 1,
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
          machineInstances: [
            expect.objectContaining({ machine: "cart", machineVersion: 1, instances: 7 }),
          ],
        }),
      }),
    );
  });

  it("distinguishes 'not measured' from 'not asked'", async () => {
    const written: Array<Record<string, unknown>> = [];
    const audit = createEvidenceWorkflowDefinitionAudit(async (input) => {
      written.push((input.metadata ?? {}) as Record<string, unknown>);
    });

    await audit(auditEvent({ machineInstances: null }));
    await audit(auditEvent());

    expect(written[0]).toHaveProperty("machineInstances", "not-measured");
    expect(written[1]).not.toHaveProperty("machineInstances");
  });
});
