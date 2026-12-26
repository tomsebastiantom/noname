import { describe, expect, it, vi } from "vitest";
import type { WorkflowDocument } from "./document";
import { WORKFLOW_LIFECYCLE_CODES } from "./lifecycle";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts } from "./ports";
import { createWorkflowTestService, type WorkflowService } from "./testing/author";

/**
 * RFC-WORKFLOW-005 — the lifecycle as the **service** enforces it.
 *
 * The cases the RFC's acceptance names, one per rule: publishing freezes a version, an edit after publish is a new
 * draft/version, a start pins the version it resolved, retirement refuses a new start but lets a parked run settle, a
 * `workflow` step cannot pin a retired callee, and a retired name is a coded conflict rather than a 404.
 *
 * Every case here fails on `2c59b1c4`, where `workflow_documents` had the `archived` status but nothing wrote it, a
 * start resolved "the newest published row" (so a retired head was a 404 and could not fall back), and a `workflow`
 * step resolved its callee the same way.
 */
const ORG = "org-1";
const ACTOR = { kind: "human" as const, id: "admin-1" };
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
  const service = createWorkflowTestService({ store, ports: ports(), now: () => now });
  return {
    store,
    service,
    advanceTo: (at: Date) => {
      now = at;
    },
  };
}

async function draft(service: WorkflowService, document: unknown) {
  const created = await service.createWorkflow(ORG, ACTOR, document);
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  const draft = created.value.versions.find((version) => version.status === "draft");
  if (!draft) throw new Error("created workflow has no working draft");
  return draft;
}

async function publish(service: WorkflowService, document: unknown) {
  const created = await draft(service, document);
  const published = await service.publish(ORG, ACTOR, created.id);
  if (!published.ok) throw new Error(published.error);
  return published.value;
}

/** S1: save a new working draft on the workflow that owns the version and publish it as the next version. */
async function publishNext(
  service: WorkflowService,
  previous: { workflowId: string },
  document: unknown,
) {
  const saved = await service.saveDraft(ORG, ACTOR, previous.workflowId, document);
  if (!saved.ok) throw new Error(JSON.stringify(saved.issues));
  const draft = saved.value.versions.find((version) => version.status === "draft");
  if (!draft) throw new Error("publishNext: no working draft");
  const published = await service.publish(ORG, ACTOR, draft.id);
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

describe("the store CAS moves exactly the states the transition table allows", () => {
  it("publishes from draft only, and retires from draft or published only", async () => {
    const { store } = setup();
    // One version per source state, straight through the adapter (no service): the adapter is the last place a wrong
    // state could slip in, and its predicate is derived from `WORKFLOW_TRANSITIONS`.
    const cases: Array<{
      status: "draft" | "published" | "archived";
      publishes: boolean;
      retires: boolean;
    }> = [
      { status: "draft", publishes: true, retires: true },
      { status: "published", publishes: false, retires: true },
      { status: "archived", publishes: false, retires: false },
    ];
    for (const entry of cases) {
      const owner = await store.createWorkflow({
        orgId: ORG,
        name: `cas-${entry.status}`,
        document: finishing(`cas-${entry.status}`, "one"),
        createdBy: ACTOR.id,
      });
      // createWorkflow already wrote version 1 as the working draft: use that row.
      const row = (await store.listDocumentVersions(ORG, owner.id))[0]!;
      if (entry.status === "published") await store.markPublished(ORG, row.id, T0);
      if (entry.status === "archived") {
        await store.markPublished(ORG, row.id, T0);
        await store.markRetired(ORG, row.id);
      }
      expect((await store.getDocument(ORG, row.id))?.version).toBe(1);
      expect(Boolean(await store.markPublished(ORG, row.id, T0)), `publish ${entry.status}`).toBe(
        entry.publishes,
      );
      // Re-read: a failed publish must not have changed the state the retire check then sees.
      const current = await store.getDocument(ORG, row.id);
      if (current?.status === "archived") {
        expect(entry.retires, `retire ${entry.status} (already archived)`).toBe(false);
        continue;
      }
      expect(Boolean(await store.markRetired(ORG, row.id)), `retire ${entry.status}`).toBe(
        entry.retires,
      );
    }
  });
});

describe("the service enforces the transition actors itself (RFC-WORKFLOW-005 §D5)", () => {
  const AGENT = { kind: "agent" as const, id: "review-agent" };
  const TOKEN = { kind: "workflow-token" as const, id: "tok-1" };

  it("lets an agent author and save a draft, attributed to the agent", async () => {
    // D-019: the draft-only capability is real — the service admits the agent kind for `author`; publishing the
    // resulting version is still refused below.
    const { service } = setup();
    const created = await service.createWorkflow(ORG, AGENT, finishing("agents-draft", "one"));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const draft = created.value.versions.find((version) => version.status === "draft");
    expect(draft?.createdBy).toBe(AGENT.id);

    const saved = await service.saveDraft(
      ORG,
      AGENT,
      created.value.id,
      finishing("agents-draft", "two"),
    );
    expect(saved.ok).toBe(true);
  });

  it("lets an agent save a human-created draft, while the human still owns publishing", async () => {
    // The service-level half of the review finding: the in-process author gate admits the agent for saveDraft, and the
    // publish gate refuses that same agent even on a draft it just saved; the human publish still works.
    const { service } = setup();
    const created = await service.createWorkflow(ORG, ACTOR, finishing("agent-save", "one"));
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const saved = await service.saveDraft(
      ORG,
      AGENT,
      created.value.id,
      finishing("agent-save", "two"),
    );
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const draft = saved.value.versions.find((version) => version.status === "draft");
    expect(draft?.document.steps[0]?.id).toBe("two");
    if (!draft) return;

    const refused = await service.publish(ORG, AGENT, draft.id);
    expect(refused).toMatchObject({ ok: false, status: 403 });
    const published = await service.publish(ORG, ACTOR, draft.id);
    expect(published.ok).toBe(true);
  });

  it("refuses an agent identity publish, retire and start, without touching the store", async () => {
    const { store, service } = setup();
    // Publish a version as a human first, so the refusals below are about the actor, not the state.
    const created = await draft(service, finishing("actors", "one"));
    const published = await service.publish(ORG, ACTOR, created.id);
    expect(published.ok).toBe(true);
    // A **snapshot**, not a reference: the memory store answers a copy (as the SQL adapter does), and
    // `structuredClone` keeps the assertion honest even if an adapter later hands back a live object — comparing the same
    // object to itself would prove nothing (RFC-WORKFLOW-005 §D2).
    const before = structuredClone(await store.getDocument(ORG, created.id));
    // The whole set, not one row: a refusal that quietly added/removed/altered a *different* version would pass a
    // single-row check.
    const beforeSet = (await store.listDocuments(ORG)).map((row) => `${row.id}@${row.status}`);

    const publishRefused = await service.publish(ORG, AGENT, created.id);
    expect(publishRefused).toMatchObject({ ok: false, status: 403 });
    if (!publishRefused.ok) expect(publishRefused.code).toBe(WORKFLOW_LIFECYCLE_CODES.forbidden);

    const retireRefused = await service.retire(ORG, AGENT, created.id);
    expect(retireRefused).toMatchObject({ ok: false, status: 403 });
    if (!retireRefused.ok) expect(retireRefused.code).toBe(WORKFLOW_LIFECYCLE_CODES.forbidden);

    const startRefused = await service.startRun(ORG, AGENT, { name: "actors" }, []);
    expect(startRefused).toMatchObject({ ok: false, status: 403 });

    // Nothing moved: the refusals are gates, not attempts. The whole set is compared, not just the targeted row — the
    // memory adapter answers copies, so this cannot pass by sharing a reference.
    expect(await store.getDocument(ORG, created.id)).toEqual(before);
    expect((await store.listDocuments(ORG)).map((row) => `${row.id}@${row.status}`)).toEqual(
      beforeSet,
    );
  });

  it("says what the agent actually tried to do (cancel is not start)", async () => {
    const { service } = setup();
    await publish(service, parking("cancel-message", "v1"));
    const started = await service.startRun(ORG, ACTOR, { name: "cancel-message" }, []);
    if (!started.ok) throw new Error(started.error);

    const refused = await service.cancelRun(ORG, AGENT, started.value.run.id);
    expect(refused).toMatchObject({ ok: false, status: 403 });
    if (refused.ok) return;
    // The *rule* is the start rule ("whoever may start may stop"), but the *sentence* is about cancelling: telling an
    // agent it "may not start a workflow definition" when it tried to cancel a run is a misleading refusal.
    expect(refused.error).toContain("cancel a workflow run");
    expect(refused.error).toContain("An agent identity");
  });

  it("admits a scoped workflow token to start but not to publish", async () => {
    const { service } = setup();
    await publish(service, finishing("token-start", "one"));

    const started = await service.startRun(ORG, TOKEN, { name: "token-start" }, []);
    expect(started.ok).toBe(true);

    const created = await draft(service, finishing("token-start", "two"));
    const refused = await service.publish(ORG, TOKEN, created.id);
    expect(refused).toMatchObject({ ok: false, status: 403 });
  });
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
    // A **snapshot**, not a reference: the memory store answers a copy (as the SQL adapter does), and
    // `structuredClone` keeps the assertion honest even if an adapter later hands back a live object — comparing the same
    // object to itself would prove nothing (RFC-WORKFLOW-005 §D2).
    const before = structuredClone(await store.getDocument(ORG, created.id));

    // The "edit": a save of the same name with a different body. It cannot touch v1 — it is a new row.
    const saved = await service.saveDraft(
      ORG,
      ACTOR,
      published.value.workflowId,
      finishing("immutable", "two"),
    );
    if (!saved.ok) throw new Error(JSON.stringify(saved.issues));
    const v2 = saved.value.versions.find((version) => version.status === "draft");
    if (!v2) throw new Error("expected the working draft");
    expect(v2.version).toBe(2);
    expect(v2.status).toBe("draft");

    const after = await store.getDocument(ORG, created.id);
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
    expect(retired.value.definition.status).toBe("archived");
    // A draft nobody published has no callers; the blast radius is still answered rather than omitted.
    expect(retired.value.callers).toEqual({ published: 0, names: [] });

    const start = await service.startRun(ORG, ACTOR, { name: "withdrawn" }, []);
    expect(start.ok).toBe(false);
    if (start.ok) return;
    expect(start.code).toBe(WORKFLOW_LIFECYCLE_CODES.retired);
    // Withdrawn, not retired: the version never ran, so the refusal must not claim it did.
    expect(start.error).toContain("withdrawn before it was ever published");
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
    const saved = await service.saveDraft(ORG, ACTOR, v1.workflowId, finishing("pin", "two"));
    if (!saved.ok) throw new Error(JSON.stringify(saved.issues));

    const started = await service.startRun(ORG, ACTOR, { workflowId: v1.workflowId }, []);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.run.definitionId).toBe(v1.id);
    expect(started.value.run.version).toBe(1);
  });

  it("keeps a run on the version it pinned after a newer version is published", async () => {
    const { service, advanceTo } = setup();
    const v1Compat = await publish(service, parking("compat", "v1"));
    const started = await service.startRun(ORG, ACTOR, { workflowId: v1Compat.workflowId }, []);
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.status).toBe("waiting");
    expect(started.value.run.version).toBe(1);

    // v2 has a different step list; the parked run must follow v1's, or the pin means nothing.
    const v2 = await publishNext(service, v1Compat, finishing("compat", "v2-only"));
    expect(v2.version).toBe(2);
    expect(v2.workflowId).toBe(v1Compat.workflowId);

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

  it("falls back to the previous published version when the head is retired — and records it", async () => {
    const { service } = setup();
    const v1 = await publish(service, finishing("rollback", "one"));
    const v2 = await publishNext(service, v1, finishing("rollback", "two"));
    expect(v2.version).toBe(2);
    expect(v2.workflowId).toBe(v1.workflowId);

    await service.retire(ORG, ACTOR, v2.id);
    const start = await service.startRun(ORG, ACTOR, { name: "rollback" }, []);
    if (!start.ok) throw new Error(start.error);
    expect(start.value.run.definitionId).toBe(v1.id);
    expect(start.value.run.version).toBe(1);
    // The rollback is not silent: the first-tick event carries why the run is on v1 (RFC-WORKFLOW-005 §D3).
    const started = start.value.events.find((event) => event.type === "run_started");
    expect(started?.payload.fallbackFrom).toBe(2);

    // A start that runs the head records nothing: the signal means "older than the newest published", not "started".
    await publish(service, finishing("rollback-head", "one"));
    const head = await service.startRun(ORG, ACTOR, { name: "rollback-head" }, []);
    if (!head.ok) throw new Error(head.error);
    expect(
      head.value.events.find((event) => event.type === "run_started")?.payload.fallbackFrom,
    ).toBeUndefined();
  });

  it("answers a retirement with the published callers it affects", async () => {
    const { service } = setup();
    const callee = await publish(service, finishing("blast", "mark"));
    await publish(service, {
      name: "blast-caller",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { workflowId: callee.workflowId } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    // A draft caller is not a blast radius: it cannot run, so nothing re-resolves it.
    await draft(service, {
      name: "blast-draft-caller",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { workflowId: callee.workflowId } },
        { id: "done", kind: "end", params: {} },
      ],
    });

    const retired = await service.retire(ORG, ACTOR, callee.id);
    if (!retired.ok) throw new Error(retired.error);
    expect(retired.value.callers).toEqual({ published: 1, names: ["blast-caller"] });
  });

  it("records the callee fallback on the child when a caller resolves an older version", async () => {
    const { service } = setup();
    const calleeV1 = await publish(service, finishing("callee-fallback", "one"));
    const calleeV2 = await publishNext(service, calleeV1, finishing("callee-fallback", "two"));
    await publish(service, {
      name: "caller-fallback",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { workflowId: calleeV1.workflowId } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    // Retire the callee's head: the caller's step now resolves v1 instead of v2, and the child says so.
    await service.retire(ORG, ACTOR, calleeV2.id);

    const started = await service.startRun(ORG, ACTOR, { name: "caller-fallback" }, []);
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.status).toBe("done");
    const childRef = started.value.run.facts.call as { runId: string; status: string };
    const child = await service.getRun(ORG, childRef.runId);
    if (!child) throw new Error("expected the child run");
    expect(child.run.definitionId).toBe(calleeV1.id);
    const startedEvent = child.events.find((event) => event.type === "run_started");
    expect(startedEvent?.payload.fallbackFrom).toBe(2);
  });

  it('says "withdrawn" when a callee never published, and "retired" when it did', async () => {
    const { service } = setup();
    // A callee that was only ever a draft, then withdrawn: the parent must be told it was withdrawn, not retired.
    const withdrawn = await draft(service, finishing("callee-withdrawn", "mark"));
    const retired = await publish(service, finishing("callee-retired", "mark"));
    for (const [name, target] of [
      ["callee-withdrawn", withdrawn],
      ["callee-retired", retired],
    ] as const) {
      await publish(service, {
        name: `caller-${name}`,
        trigger: { event: "order.paid" },
        steps: [
          { id: "call", kind: "workflow", params: { workflowId: target.workflowId } },
          { id: "done", kind: "end", params: {} },
        ],
      });
    }
    await service.retire(ORG, ACTOR, withdrawn.id);
    await service.retire(ORG, ACTOR, retired.id);

    const withdrawnRun = await service.startRun(
      ORG,
      ACTOR,
      { name: "caller-callee-withdrawn" },
      [],
    );
    if (!withdrawnRun.ok) throw new Error(withdrawnRun.error);
    expect(withdrawnRun.value.run.status).toBe("failed");
    expect(withdrawnRun.value.run.error).toContain("was withdrawn at version 1");

    const retiredRun = await service.startRun(ORG, ACTOR, { name: "caller-callee-retired" }, []);
    if (!retiredRun.ok) throw new Error(retiredRun.error);
    expect(retiredRun.value.run.error).toContain("was retired at version 1");
  });

  it("refuses a `workflow` step that would pin a retired callee", async () => {
    const { service } = setup();
    const callee = await publish(service, finishing("callee", "mark"));
    await publish(service, {
      name: "caller",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { workflowId: callee.workflowId } },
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
