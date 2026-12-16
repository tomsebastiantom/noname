import { cartStateMachine } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { ConflictError, ValidationError } from "../../kernel/errors/domain-error";
import { createCutoverTestStack } from "./cutover-test-stack";

/**
 * **What one attempt costs, and what one occurrence is** (L31 round 2, review P1-7).
 *
 * The cutover replaced an in-process comparison with a real workflow run per transition, so two properties that used to be
 * free are now worth pinning down in a test:
 *
 * 1. **an occurrence is one commit, not one run.** The CAS (`expectedRevision`) is checked before the computer runs, so a
 *    *stale* attempt costs nothing; but two attempts at the **same** revision both pass that read and both compute, so a race
 *    writes two runs carrying the same `occurrenceKey` and one commit. That is the rule, recorded: occurrence identity is
 *    "one commit per `(instanceId, revision)`"; a run is an *attempt*. A future effect step needs a claim keyed by
 *    `(instanceId, revision)` precisely because the run is not unique — the obligation RFC-006 §6 states (trigger: the first
 *    document that emits `send`/`export`).
 * 2. **a refused attempt is not free.** A rejection or a computation failure still writes one run (the document ran) plus one
 *    transition-log row, and nothing else. The rows are guest-reachable (`addToCart` on a paid cart is refused, and the
 *    storefront lane is publishable-key), which is why the figure is recorded here rather than hand-waved: ~14 rows+events per
 *    refused attempt is the accepted cost of the document being the computer. The mitigation if it ever matters is a
 *    short-circuit for a **declared** refusal (the definition answers `states[state].on[event]` without a run), which is
 *    deliberately not done yet: it would move "which answer is a rejection" into the orchestrator, and that is the computer's
 *    job.
 */
const ORG = "org-attempts";

async function runCount(
  stack: Awaited<ReturnType<typeof createCutoverTestStack>>,
): Promise<{ total: number; occurrenceKeys: string[] }> {
  const page = await stack.workflowStore.listRuns(ORG, {}, { limit: 100, position: null });
  const runs = await Promise.all(page.map((run) => stack.workflowStore.getRun(ORG, run.id)));

  return {
    total: await stack.workflowStore.countRuns(ORG, {}),
    occurrenceKeys: runs.map((run) => String(run?.input.occurrenceKey ?? "")).sort(),
  };
}

describe("one occurrence, one commit — even when a race writes two runs", () => {
  it("writes two runs for one occurrence and commits exactly once", async () => {
    const stack = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartStateMachine],
    });
    const started = await stack.engine.start(ORG, "cart", {});
    const revision = started.revision ?? 1;

    const attempts = await Promise.allSettled([
      stack.engine.transition(ORG, started.id, "addToCart", { items: [{ id: "p1" }] }, revision),
      stack.engine.transition(ORG, started.id, "addToCart", { items: [{ id: "p1" }] }, revision),
    ]);

    const committed = attempts.filter((attempt) => attempt.status === "fulfilled");
    const refused = attempts.find((attempt) => attempt.status === "rejected");
    expect(committed).toHaveLength(1);
    expect(refused?.status === "rejected" ? refused.reason : null).toBeInstanceOf(ConflictError);

    // One occurrence (`<instanceId>:<revision>`) — two runs, because both attempts computed before either committed.
    const runs = await runCount(stack);
    expect(runs.total).toBe(2);
    expect(new Set(runs.occurrenceKeys)).toEqual(new Set([`${started.id}:${revision}`]));

    // One commit: the loser's CAS throws before it can log, so there is exactly one transition row.
    expect(await stack.storage.listTransitions(started.id)).toHaveLength(1);
    expect((await stack.engine.getInstance(ORG, started.id))?.revision).toBe(revision + 1);
  });

  it("refuses a stale attempt before the computer runs, so it costs no run", async () => {
    const stack = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartStateMachine],
    });
    const started = await stack.engine.start(ORG, "cart", {});
    const revision = started.revision ?? 1;
    await stack.engine.transition(
      ORG,
      started.id,
      "addToCart",
      { items: [{ id: "p1" }] },
      revision,
    );
    const afterFirst = await runCount(stack);
    expect(afterFirst.total).toBe(1);

    // The same (now stale) revision: refused by the CAS read, so no second run and no transition row.
    await expect(
      stack.engine.transition(ORG, started.id, "addToCart", { items: [{ id: "p2" }] }, revision),
    ).rejects.toBeInstanceOf(ConflictError);
    expect((await runCount(stack)).total).toBe(1);
    expect(await stack.storage.listTransitions(started.id)).toHaveLength(1);
  });
});

describe("a refused attempt costs one run and one log row, and changes nothing", () => {
  it("records the rejection, writes the run, and leaves the instance where it was", async () => {
    const stack = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartStateMachine],
    });
    // A live instance in `paid`: `addToCart` is not declared there, so the document refuses it.
    const paid = await stack.storage.createInstance(ORG, "cart", "paid", { paymentRef: "pi_1" }, 1);

    await expect(stack.engine.transition(ORG, paid.id, "addToCart")).rejects.toBeInstanceOf(
      ValidationError,
    );

    const runs = await stack.workflowStore.listRuns(ORG, {}, { limit: 10, position: null });
    expect(await stack.workflowStore.countRuns(ORG, {})).toBe(1);
    const run = await stack.workflowStore.getRun(ORG, runs[0]?.id ?? "");
    expect(run?.input.occurrenceKey).toBe(`${paid.id}:1`);
    expect(run?.status).toBe("failed");

    const transitions = await stack.storage.listTransitions(paid.id);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({
      event: "addToCart",
      success: false,
      error: "Event addToCart was rejected in state paid",
    });
    // No commit: the instance keeps its state and its revision.
    expect(await stack.engine.getInstance(ORG, paid.id)).toMatchObject({
      currentState: "paid",
      revision: 1,
    });
  });
});
