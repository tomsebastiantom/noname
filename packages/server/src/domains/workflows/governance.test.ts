import { describe, expect, it, vi } from "vitest";
import type { WorkflowDocument } from "./document";
import { WORKFLOW_LIFECYCLE_CODES } from "./lifecycle";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts } from "./ports";
import { createWorkflowService, type WorkflowService } from "./service";

/**
 * RFC-WORKFLOW-005 — the lifecycle as the **service** enforces it.
 *
 * The cases the RFC's acceptance names, one per rule: publishing freezes a version, an edit after publish is a new
 * draft/version, a start pins the version it resolved, retirement refuses a new start but lets a parked run settle, a
 * `workflow` step cannot pin a retired callee, and a retired name is a coded conflict rather than a 404.
 *
 * Every case here fails on `2c59b1c4`, where `workflow_definitions` had the `archived` status but nothing wrote it, a
 * start resolved "the newest published row" (so a retired head was a 404 and could not fall back), and a `workflow`
 * step resolved its callee the same way.
 */
const ORG = "org-1";
const ACTOR = "admin-1";
const T0 = new Date("2026-12-08T12:00:00.000Z");
const HOUR = 3_600_000;

function ports(): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

interface Harness {
  store: ReturnType<typeof createMemoryWorkflowStore>;
  service: WorkflowService;
  advanceTo: (at: Date) => void;
}

function setup(): Harness {
  let now = T0;
  const store = createMemoryWorkflowStore();
  const service = createWorkflowService({ store, ports: ports(), now: () => now });
  return {
    store,
    service,
    advanceTo: (at: Date) => {
      now = at;
    },
  };
}

async function draft(service: WorkflowService, document: unknown) {
  const created = await service.createDraft(ORG, ACTOR, document);
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  return created.value;
}

async function publish(service: WorkflowService, document: unknown) {
  const created = await draft(service, document);
  const published = await service.publish(ORG, ACTOR, created.id);
  if (!published.ok) throw new Error(published.error);
  return published.value;
}

/** A workflow that parks: the shape that lets a run be in flight while its version's lifecycle changes. */
const parking = (name: string, reason: string): WorkflowDocument => ({
  name,
  trigger: { event: "order.paid" },
  steps: [
    { id: "pause", kind: "wait", params: { hours: 1 } },
    { id: "stop", kind: "end", params: { reason } },
  ],
});

/** A workflow that finishes in one tick, with a distinct step id per version. */
const finishing = (name: string, stepId: string): WorkflowDocument => ({
  name,
  trigger: { event: "order.paid" },
  steps: [
    { id: stepId, kind: "transform", params: { expr: "'v'" } },
    { id: "done", kind: "end", params: {} },
  ],
});

describe("publish freezes a version", () => {
  it("publishes exactly once and refuses a second publish with a code", async () => {
    const { service } = setup();
    const created = await draft(service, finishing("freeze", "one"));

    const published = await service.publish(ORG, ACTOR, created.id);
    expect(published.ok).toBe(true);
    if (!published.ok) return;
    expect(published.value.status).toBe("published");
    expect(published.value.publishedAt).toEqual(T0);

    const again = await service.publish(ORG, ACTOR, created.id);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.status).toBe(409);
    expect(again.code).toBe(WORKFLOW_LIFECYCLE_CODES.alreadyPublished);
    expect(again.error).toContain("already published");
  });

  it("leaves the published row byte-for-byte alone when a later edit arrives", async () => {
    const { store, service } = setup();
    const created = await draft(service, finishing("immutable", "one"));
    const published = await service.publish(ORG, ACTOR, created.id);
    if (!published.ok) throw new Error(published.error);
    const before = await store.getDefinition(ORG, created.id);

    // The "edit": a save of the same name with a different body. It cannot touch v1 — it is a new row.
    const v2 = await draft(service, finishing("immutable", "two"));
    expect(v2.version).toBe(2);
    expect(v2.status).toBe("draft");

    const after = await store.getDefinition(ORG, created.id);
    expect(after).toEqual(before);
    if (!after) throw new Error("expected the published version to still exist");
    expect(after.status).toBe("published");
    expect(after.document).toEqual(published.value.document);
    // The edited body lives at v2, which refuses to run until it is published.
    expect(after.document.steps[0]?.id).toBe("one");
    expect(v2.document.steps[0]?.id).toBe("two");
  });

  it("refuses to publish a retired version", async () => {
    const { service } = setup();
    const created = await draft(service, finishing("retired-publish", "one"));
    await service.publish(ORG, ACTOR, created.id);
    await service.retire(ORG, ACTOR, created.id);

    const again = await service.publish(ORG, ACTOR, created.id);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.status).toBe(409);
    expect(again.code).toBe(WORKFLOW_LIFECYCLE_CODES.retired);
  });

  it("retires a draft by withdrawal, and a withdrawn draft never runs", async () => {
    const { service } = setup();
    const created = await draft(service, finishing("withdrawn", "one"));

    const retired = await service.retire(ORG, ACTOR, created.id);
    expect(retired.ok).toBe(true);
    if (!retired.ok) return;
    expect(retired.value.status).toBe("archived");

    const start = await service.startRun(ORG, ACTOR, { name: "withdrawn" }, []);
    expect(start.ok).toBe(false);
    if (start.ok) return;
    expect(start.code).toBe(WORKFLOW_LIFECYCLE_CODES.retired);
  });

  it("refuses a second retire with the retired code", async () => {
    const { service } = setup();
    const created = await draft(service, finishing("double-retire", "one"));
    await service.publish(ORG, ACTOR, created.id);
    expect((await service.retire(ORG, ACTOR, created.id)).ok).toBe(true);

    const again = await service.retire(ORG, ACTOR, created.id);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.status).toBe(409);
    expect(again.code).toBe(WORKFLOW_LIFECYCLE_CODES.retired);
    expect(again.error).toContain("already retired");
  });
});

describe("a start pins the version it resolved", () => {
  it("hands the run the resolved version, not the newest row", async () => {
    const { service } = setup();
    const v1 = await publish(service, finishing("pin", "one"));
    // A newer draft exists; the start must still run the published head.
    await draft(service, finishing("pin", "two"));

    const started = await service.startRun(ORG, ACTOR, { name: "pin" }, []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.run.definitionId).toBe(v1.id);
    expect(started.value.run.version).toBe(1);
  });

  it("keeps a run on the version it pinned after a newer version is published", async () => {
    const { service, advanceTo } = setup();
    await publish(service, parking("compat", "v1"));
    const started = await service.startRun(ORG, ACTOR, { name: "compat" }, []);
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.status).toBe("waiting");
    expect(started.value.run.version).toBe(1);

    // v2 has a different step list; the parked run must follow v1's, or the pin means nothing.
    const v2 = await publish(service, finishing("compat", "v2-only"));
    expect(v2.version).toBe(2);

    advanceTo(new Date(T0.getTime() + 2 * HOUR));
    const resumed = await service.resumeRun(ORG, started.value.run.id);
    if (!resumed.ok) throw new Error(resumed.error);
    expect(resumed.value.run.version).toBe(1);
    expect(resumed.value.run.status).toBe("done");
    const stepIds = resumed.value.events.map((event) => event.stepId);
    // v1's steps ran (it parked on `pause`, then finished) and v2's step never appears: the pin is the document the run
    // advances, not just the version number it prints.
    expect(stepIds).toContain("pause");
    expect(stepIds).toContain("stop");
    expect(stepIds).not.toContain("v2-only");
  });
});

describe("retirement", () => {
  it("refuses a new start with a coded conflict, not a 404", async () => {
    const { service } = setup();
    const created = await publish(service, finishing("gone", "one"));
    await service.retire(ORG, ACTOR, created.id);

    const start = await service.startRun(ORG, ACTOR, { name: "gone" }, []);
    expect(start.ok).toBe(false);
    if (start.ok) return;
    expect(start.status).toBe(409);
    expect(start.code).toBe(WORKFLOW_LIFECYCLE_CODES.retired);
    expect(start.error).toContain('"gone" was retired at version 1');
    // The message says what still works, because that is the guarantee an operator needs at that moment.
    expect(start.error).toContain("still settles");
  });

  it("lets a parked run settle after its version is retired", async () => {
    const { service, advanceTo } = setup();
    const created = await publish(service, parking("settles", "v1"));
    const started = await service.startRun(ORG, ACTOR, { name: "settles" }, []);
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.status).toBe("waiting");

    // Retirement is not a cancellation: the run is untouched, still waiting, and still resumable.
    const retired = await service.retire(ORG, ACTOR, created.id);
    expect(retired.ok).toBe(true);
    const parked = await service.getRun(ORG, started.value.run.id);
    expect(parked?.run.status).toBe("waiting");
    expect(parked?.run.finishedAt).toBeNull();

    advanceTo(new Date(T0.getTime() + 2 * HOUR));
    const resumed = await service.resumeRun(ORG, started.value.run.id);
    if (!resumed.ok) throw new Error(resumed.error);
    expect(resumed.value.run.status).toBe("done");
    expect(resumed.value.run.version).toBe(1);
  });

  it("falls back to the previous published version when the head is retired", async () => {
    const { service } = setup();
    const v1 = await publish(service, finishing("rollback", "one"));
    const v2 = await publish(service, finishing("rollback", "two"));
    expect(v2.version).toBe(2);

    await service.retire(ORG, ACTOR, v2.id);
    const start = await service.startRun(ORG, ACTOR, { name: "rollback" }, []);
    if (!start.ok) throw new Error(start.error);
    expect(start.value.run.definitionId).toBe(v1.id);
    expect(start.value.run.version).toBe(1);
  });

  it("refuses a `workflow` step that would pin a retired callee", async () => {
    const { service } = setup();
    const callee = await publish(service, finishing("callee", "mark"));
    await publish(service, {
      name: "caller",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { name: "callee" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    await service.retire(ORG, ACTOR, callee.id);

    const started = await service.startRun(ORG, ACTOR, { name: "caller" }, []);
    if (!started.ok) throw new Error(started.error);
    // The step fails with the reason (it is a run-level failure, not a start refusal: the parent's own version is fine).
    expect(started.value.run.status).toBe("failed");
    expect(started.value.run.error).toContain("retired at version 1");
    expect(started.value.run.error).toContain("cannot pin a retired version");
  });
});
