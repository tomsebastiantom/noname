import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowDocumentAuditEvent } from "./definition-audit";
import { createWorkflowsDomain } from "./index";
import { createMemoryWorkflowStore } from "./memory-store";

/**
 * L107 — composition forwarding for the workflows domain.
 *
 * The domain's `documentAudit` option must reach the service that owns the emission, not only the routes. This test
 * drives the composed service directly (no HTTP route, so no route-side emission path exists) and asserts the row plus
 * the production warning contract on a missing sink.
 */
const ORG = "org-1";
const ACTOR = { kind: "human" as const, id: "admin-1" };

function ports() {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

const document = {
  name: "domain-audit",
  trigger: { event: "order.paid" },
  steps: [{ id: "done", kind: "end", params: {} }],
};

describe("createWorkflowsDomain forwards documentAudit to the service", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("emits one row through the composed service and warns only when the sink is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_ROLE", "api");
    const missingWarning = () =>
      warn.mock.calls.some(
        ([line]) => typeof line === "string" && line.includes("workflows.definition.audit.missing"),
      );

    const recorded: WorkflowDocumentAuditEvent[] = [];
    const domain = createWorkflowsDomain({
      store: createMemoryWorkflowStore(),
      ports: ports(),
      documentAudit: (event) => {
        recorded.push(event);
      },
      workerErrorSink: null,
    });

    const created = await domain.service.createWorkflow(ORG, ACTOR, document);
    expect(created.ok).toBe(true);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      action: "workflow.definition.drafted",
      orgId: ORG,
      actorId: ACTOR.id,
      actorKind: "human",
    });
    expect(missingWarning()).toBe(false);

    // Positive control: production construction without the sink warns at the service authority.
    createWorkflowsDomain({
      store: createMemoryWorkflowStore(),
      ports: ports(),
      workerErrorSink: null,
    });
    expect(missingWarning()).toBe(true);
  });
});
