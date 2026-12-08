import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { describe, expect, it, vi } from "vitest";
import { ConflictError, ValidationError } from "../../kernel/errors/domain-error";
import { NoTranslatedDocumentError } from "../workflows/document-computer";
import { createCutoverTestStack } from "./cutover-test-stack";

/**
 * **The orchestrator over the production computer** — the behaviour lock for the machine path after the cutover
 * (RFC-WORKFLOW-006 §7 step 5, L31).
 *
 * It used to be `engine.test.ts`, "XState execution": start, transition, reload from persisted state, reject an unhandled
 * event, one winner under a concurrent write, the S11 post-commit rule with its replay repair, and the generic search
 * fallback. All of that is orchestration and survives; what computed the transition no longer exists. So the file is now
 * driven by the **real** composition — `createCutoverTestStack` builds the domain exactly as `bootstrap.ts` does, with the
 * document computer over published translated documents — and the cases that used to rely on XState's own semantics
 * (a guard registry, a target read from `on[event].target`) are gone with it: guards are data in the document now, and the
 * money path over the real HTTP routes is `cutover-money-path.test.ts`'s job.
 *
 * The last case is the cutover's teeth: with no published document the transition **fails**, loudly. There is no fallback
 * to the old engine to fall back to.
 */

const ORG = "org-engine-cutover";

function startStack() {
  return createCutoverTestStack({ orgId: ORG, definitions: [cartMachineDefinition] });
}

describe("the orchestrator over the production (document) computer", () => {
  it("starts from the definition's initial state and commits a document-computed transition", async () => {
    const { engine } = await startStack();

    const started = await engine.start(ORG, "cart", { cartId: "cart-1" });
    expect(started.currentState).toBe("active");
    expect(started.definitionVersion).toBe(1);

    const updated = await engine.transition(ORG, started.id, "addToCart", {
      items: [{ productId: "p1", quantity: 1 }],
    });
    // `active --addToCart--> active`: the document took the edge and the engine's context rule ("event params are context
    // updates") still holds.
    expect(updated.currentState).toBe("active");
    expect(updated.context).toEqual({
      cartId: "cart-1",
      items: [{ productId: "p1", quantity: 1 }],
    });
    expect(updated.revision).toBe(2);

    const reloaded = await engine.getInstance(ORG, started.id);
    expect(reloaded?.currentState).toBe("active");
    expect(reloaded?.context).toEqual(updated.context);
  });

  it("rejects an unhandled event with the machine's sentence, and changes nothing", async () => {
    const { engine, storage } = await startStack();
    // A live instance in `paid` (the end-state decision: instances are data and are not migrated).
    const paid = await storage.createInstance(ORG, "cart", "paid", { paymentRef: "pi_1" }, 1);

    await expect(engine.transition(ORG, paid.id, "addToCart")).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(engine.transition(ORG, paid.id, "addToCart")).rejects.toThrow(
      "Event addToCart was rejected in state paid",
    );
    const unchanged = await engine.getInstance(ORG, paid.id);
    expect(unchanged?.currentState).toBe("paid");
    expect(unchanged?.revision).toBe(1);
  });

  it("allows only one concurrent transition against the same revision", async () => {
    const { engine, storage } = await startStack();
    const paid = await storage.createInstance(ORG, "cart", "paid", {}, 1);

    const attempts = await Promise.allSettled([
      engine.transition(ORG, paid.id, "REFUND_ORDER", { refundRevision: 1 }, 1),
      engine.transition(ORG, paid.id, "REFUND_ORDER", { refundRevision: 1 }, 1),
    ]);
    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    const rejected = attempts.find((attempt) => attempt.status === "rejected");
    expect(rejected?.status === "rejected" ? rejected.reason : null).toBeInstanceOf(ConflictError);
    expect(await engine.getInstance(ORG, paid.id)).toMatchObject({
      currentState: "refund_pending",
      revision: 2,
    });
  });

  it("does not fail a committed transition when the hook throws, and can still repair by replay", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      let hookCalls = 0;
      const { engine } = await createCutoverTestStack({
        orgId: ORG,
        definitions: [cartMachineDefinition],
        hooks: {
          async onTransitionComplete() {
            hookCalls += 1;
            if (hookCalls === 1) throw new Error("projection unavailable");
          },
        },
      });
      const started = await engine.start(ORG, "cart", { ownerUserId: "user-1" });

      // S11: `commitTransition` persists the new state *before* the hook runs, so a hook failure must not be reported as a
      // failed transition — that told the caller the opposite of what happened, and the natural retry then fails on a
      // revision conflict. The failure is logged instead.
      await expect(
        engine.transition(ORG, started.id, "checkout", { email: "a@b.test" }),
      ).resolves.toMatchObject({ currentState: "awaiting_payment" });
      expect((await engine.getInstance(ORG, started.id))?.currentState).toBe("awaiting_payment");
      expect(errorSpy).toHaveBeenCalled();
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain("post-commit hook failed");

      const replay = engine.replayPersistedTransition;
      if (!replay) throw new Error("the engine must expose the repair path");
      // The projection is still missing, which is what replay exists to repair; a mismatched expectation is not repaired.
      await expect(
        replay.call(
          engine,
          ORG,
          started.id,
          "checkout",
          { email: "other" },
          "awaiting_payment",
          "active",
        ),
      ).resolves.toBe(false);
      await expect(
        replay.call(
          engine,
          ORG,
          started.id,
          "checkout",
          { email: "a@b.test" },
          "awaiting_payment",
          "active",
        ),
      ).resolves.toBe(true);
      expect(hookCalls).toBe(2);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("reports a failed replay rather than a successful one", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { engine } = await createCutoverTestStack({
        orgId: ORG,
        definitions: [cartMachineDefinition],
        hooks: {
          // Never succeeds: this is the "repair failed" case.
          async onTransitionComplete() {
            throw new Error("still unavailable");
          },
        },
      });
      const started = await engine.start(ORG, "cart", {});
      await engine.transition(ORG, started.id, "checkout", { email: "a@b.test" });

      // Here the hook *is* the operation, so returning true would claim a projection was rebuilt that was not. The caller
      // falls through to a normal transition attempt instead of a false success.
      const replay = engine.replayPersistedTransition;
      if (!replay) throw new Error("the engine must expose the repair path");
      await expect(
        replay.call(
          engine,
          ORG,
          started.id,
          "checkout",
          { email: "a@b.test" },
          "awaiting_payment",
          "active",
        ),
      ).resolves.toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("filters and orders by a generic context date with legacy createdAt fallback", async () => {
    const { engine } = await startStack();
    const laterPaid = await engine.start(ORG, "cart", {
      paidAt: "2099-01-03T12:00:00.000Z",
      orderRef: "order-later-paid",
    });
    await engine.start(ORG, "cart", {
      paidAt: "2099-01-01T12:00:00.000Z",
      orderRef: "order-earlier-paid",
    });
    const legacy = await engine.start(ORG, "cart", { orderRef: "order-legacy" });

    const page = await engine.searchInstances(ORG, {
      machineName: "cart",
      contextDateField: "paidAt",
      contextDateAfter: new Date("2099-01-02T00:00:00.000Z"),
      limit: 10,
    });

    expect(page.items.map((instance) => instance.id)).toContain(laterPaid.id);
    expect(page.items.map((instance) => instance.context.orderRef)).not.toContain(
      "order-earlier-paid",
    );
    expect(page.items.map((instance) => instance.id)).not.toContain(legacy.id);
  });

  it("applies generic context-presence filters in the search fallback", async () => {
    const { engine } = await startStack();
    const withOrder = await engine.start(ORG, "cart", {
      checkoutSnapshot: { totalMinor: 100 },
      checkoutCurrency: "usd",
    });
    await engine.start(ORG, "cart", { guest: true });

    const page = await engine.searchInstances(ORG, {
      machineName: "cart",
      contextExists: ["checkoutSnapshot"],
      contextAnyOf: { checkoutCurrency: ["USD", "usd"] },
      limit: 10,
    });

    expect(page.items.map((instance) => instance.id)).toEqual([withOrder.id]);
  });

  it("has no fallback: a pin with no published document fails the transition and leaves the instance", async () => {
    // The stack's documents exist as **drafts** (the harness's `publish: false`), which is the one state production must
    // refuse: `createDocumentTransitionComputer` throws instead of answering, and nothing in the engine rescues it — the
    // XState computer that used to be the default is deleted.
    const { engine, storage } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartMachineDefinition],
      publish: false,
    });
    const instance = await storage.createInstance(ORG, "cart", "active", {}, 1);

    await expect(engine.transition(ORG, instance.id, "addToCart")).rejects.toBeInstanceOf(
      NoTranslatedDocumentError,
    );
    const unchanged = await engine.getInstance(ORG, instance.id);
    expect(unchanged?.currentState).toBe("active");
    expect(unchanged?.revision).toBe(1);
  });
});
