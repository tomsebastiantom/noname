import { describe, expect, it, vi } from "vitest";
import type { WorkflowDocument } from "./document";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowDocumentRow, WorkflowRunnerPorts, WorkflowRunRow } from "./ports";
import { advance, FOREACH_CURSOR_FACT } from "./runner";

/**
 * A4 — **a `wait` inside `foreach`** (RFC-WORKFLOW-004 §7's first recorded gap).
 *
 * The loop runs inside one step, so the wait parks the run on the enclosing step and leaves a per-item cursor in `facts`:
 * which item, which nested step, and the facts produced so far for that item. These cases fail on `675702f1`, where the
 * grammar refused a nested wait at publish and the runner failed a nested park with "only linear steps are allowed".
 *
 * The second §7 gap (a sub-workflow that parks) is *not* claimed here — it needs a parent-resume-on-child-finish
 * transition, recorded in `docs/2026-12-05/L4-A4-FOREACH-WAIT.md` and the lane ledger.
 */
const ORG = "org-1";
const T0 = new Date("2026-12-05T12:00:00.000Z");
const MINUTE = 60_000;

function definition(document: WorkflowDocument): WorkflowDocumentRow {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    orgId: ORG,
    name: document.name,
    version: 1,
    status: "published",
    document,
    createdBy: "admin",
    createdAt: T0,
    publishedAt: T0,
    source: null,
  };
}

const loopThenDone: WorkflowDocument = {
  name: "loop-wait",
  trigger: { event: "order.paid" },
  steps: [
    {
      id: "people",
      kind: "foreach",
      params: {
        over: "input.people",
        as: "person",
        steps: [
          { id: "note", kind: "send", params: { trigger: "welcome", to: "facts.person.email" } },
          { id: "pause", kind: "wait", params: { seconds: 60 } },
        ],
      },
    },
    { id: "done", kind: "end", params: { reason: "everyone greeted" } },
  ],
};

function ports(notify = vi.fn(async () => ({ deliveryId: "delivery-1" }))): WorkflowRunnerPorts {
  return { notify, audienceMemberships: vi.fn(async () => []) };
}

async function startLoop(
  store: ReturnType<typeof createMemoryWorkflowStore>,
  people: Array<{ email: string }>,
): Promise<WorkflowRunRow> {
  return store.createRun({
    orgId: ORG,
    definitionId: definition(loopThenDone).id,
    name: loopThenDone.name,
    version: 1,
    driver: "durable",
    currentStep: "people",
    input: { people },
  });
}

describe("A4: a wait inside a foreach parks and resumes per item", () => {
  it("parks once per item, sends to each item exactly once, and collects the items in order", async () => {
    const store = createMemoryWorkflowStore();
    const notify = vi.fn(async () => ({ deliveryId: "delivery-1" }));
    const runner = ports(notify);
    const people = [{ email: "a@example.com" }, { email: "b@example.com" }];

    const first = await advance(await startLoop(store, people), definition(loopThenDone), {
      store,
      ports: runner,
      now: () => T0,
    });

    // Parked on the enclosing loop, not on the nested step: the loop is what holds the cursor.
    expect(first.status).toBe("waiting");
    expect(first.currentStep).toBe("people");
    expect(first.nextStepAt?.getTime()).toBe(T0.getTime() + MINUTE);
    const parkedCursor = (first.facts[FOREACH_CURSOR_FACT] as Record<string, unknown>).people as {
      index: number;
      next: number;
      results: unknown[];
    };
    expect(parkedCursor).toMatchObject({ index: 0, next: 2, results: [], total: 2 });
    const parked = (await store.listEvents(ORG, first.id)).find((event) => event.type === "parked");
    // "item 0 of 2", not "of 1": the count is the list's length, known when the loop parked.
    expect(parked?.payload.foreach).toEqual({ item: 0, itemCount: 2, nextNestedStep: 2 });
    expect(notify).toHaveBeenCalledTimes(1);

    // The deadline fires: the wait is not re-executed, the item completes, the second item starts and parks.
    const second = await advance(first, definition(loopThenDone), {
      store,
      ports: runner,
      now: () => new Date(T0.getTime() + 2 * MINUTE),
    });
    expect(second.status).toBe("waiting");
    expect(notify).toHaveBeenCalledTimes(2);
    const secondCursor = (second.facts[FOREACH_CURSOR_FACT] as Record<string, unknown>).people as {
      index: number;
      results: unknown[];
    };
    expect(secondCursor.index).toBe(1);
    expect(secondCursor.results).toHaveLength(1);

    // The last deadline finishes the loop and the run.
    const done = await advance(second, definition(loopThenDone), {
      store,
      ports: runner,
      now: () => new Date(T0.getTime() + 3 * MINUTE),
    });
    expect(done.status).toBe("done");
    expect(notify).toHaveBeenCalledTimes(2);
    // The step's fact is the documented array, and the cursor is gone — an interrupted loop leaves no bookkeeping behind.
    expect(done.facts.people).toEqual([
      { index: 0, item: { email: "a@example.com" }, facts: { note: { deliveryId: "delivery-1" } } },
      { index: 1, item: { email: "b@example.com" }, facts: { note: { deliveryId: "delivery-1" } } },
    ]);
    expect(done.facts[FOREACH_CURSOR_FACT]).toBeUndefined();
    // One send per item, with the item index in the idempotency key (or the second would dedupe as the first).
    expect(
      notify.mock.calls.map((call) => (call[1] as { idempotencyKey: string }).idempotencyKey),
    ).toEqual([`${done.id}:note:0:0`, `${done.id}:note:0:1`]);
  });

  it("fails honestly when the list changed under a saved cursor", async () => {
    const store = createMemoryWorkflowStore();
    const runner = ports();
    const first = await advance(
      await startLoop(store, [{ email: "a@example.com" }, { email: "b@example.com" }]),
      definition(loopThenDone),
      { store, ports: runner, now: () => T0 },
    );

    // The resumed run's input no longer holds the item the cursor points at: continuing would silently skip it.
    const shrunk: WorkflowRunRow = { ...first, input: { people: [] } };
    const result = await advance(shrunk, definition(loopThenDone), {
      store,
      ports: runner,
      now: () => new Date(T0.getTime() + 2 * MINUTE),
    });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("the list changed under the run");
  });

  it("fails when the list is the same length but different items (the fingerprint, not the count)", async () => {
    const store = createMemoryWorkflowStore();
    const runner = ports();
    const first = await advance(
      await startLoop(store, [{ email: "a@example.com" }, { email: "b@example.com" }]),
      definition(loopThenDone),
      { store, ports: runner, now: () => T0 },
    );

    // Same length, different people — an index-range check would resume into the wrong recipient.
    const rebuilt: WorkflowRunRow = {
      ...first,
      input: { people: [{ email: "a@example.com" }, { email: "c@example.com" }] },
    };
    const result = await advance(rebuilt, definition(loopThenDone), {
      store,
      ports: runner,
      now: () => new Date(T0.getTime() + 2 * MINUTE),
    });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("the list changed under the run");
  });

  it("fails rather than restarting when the cursor is unreadable", async () => {
    const store = createMemoryWorkflowStore();
    const runner = ports();
    const first = await advance(
      await startLoop(store, [{ email: "a@example.com" }, { email: "b@example.com" }]),
      definition(loopThenDone),
      { store, ports: runner, now: () => T0 },
    );

    // A cursor written by an older/broken shape must not be read as "no cursor": restarting at item 0 would repeat
    // effects the run may already have performed.
    const corrupted: WorkflowRunRow = {
      ...first,
      facts: { ...first.facts, [FOREACH_CURSOR_FACT]: { people: { index: 0 } } },
    };
    const result = await advance(corrupted, definition(loopThenDone), {
      store,
      ports: runner,
      now: () => new Date(T0.getTime() + 2 * MINUTE),
    });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("unreadable");
    // Nothing was re-sent: the loop refused before executing a nested step.
    expect(runner.notify).toHaveBeenCalledTimes(1);
  });

  it("fails a well-typed cursor that points outside its own list", async () => {
    const store = createMemoryWorkflowStore();
    const runner = ports();
    const first = await advance(
      await startLoop(store, [{ email: "a@example.com" }, { email: "b@example.com" }]),
      definition(loopThenDone),
      { store, ports: runner, now: () => T0 },
    );
    const cursor = (first.facts[FOREACH_CURSOR_FACT] as Record<string, unknown>).people;

    // Past the end of the list: a resume would look like a completed loop and skip the remaining items.
    const past: WorkflowRunRow = {
      ...first,
      facts: {
        ...first.facts,
        [FOREACH_CURSOR_FACT]: { people: { ...(cursor as object), index: 5 } },
      },
    };
    const result = await advance(past, definition(loopThenDone), {
      store,
      ports: runner,
      now: () => new Date(T0.getTime() + 2 * MINUTE),
    });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("unreadable");
  });

  it("still refuses a nested await, which needs a correlation key per item", async () => {
    const { validateWorkflowDocument } = await import("./document");
    const result = validateWorkflowDocument({
      name: "loop-await",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "people",
          kind: "foreach",
          params: {
            over: "input.people",
            steps: [
              {
                id: "answer",
                kind: "await",
                params: { event: "review.submitted", timeout: { days: 1 } },
              },
            ],
          },
        },
      ],
    });

    expect(result.valid).toBe(false);
  });
});
