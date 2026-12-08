import { createCommerceStaticContribution } from "@noname/verticals/commerce";
import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";
import { registeredGuardNames } from "./guard-registry";
import { createMachineDomain, type MachineDomainDeps } from "./index";
import { createMemoryMachineStorage, seedMachineDefinitions } from "./memory-storage";

/**
 * **The vertical's guards are registered by the domain** — a P0 the shadow found (L30).
 *
 * The mechanism, with the commit that caused it: `createMachineDomain` took `guards?: Record<string, Guard>` and
 * `bootstrap.ts` passed `commerceStatic.guards` — until `52abc684` ("every commerce wiring reads the vertical's manifest")
 * rewrote that call and dropped the `guards:` line. From then on **nothing** in production called `registerGuard`: the
 * computer reads an absent guard as `false` (it fails closed, correctly), so every guarded transition was refused as if the
 * event were not allowed. Nothing failed, because a refusal is a legal answer — the cart simply could not be paid for.
 *
 * How it was found: the shadow (RFC-WORKFLOW-006 §7 step 4) compared the live XState computer with the document computer on
 * the money path; the document said `awaiting_payment --PAYMENT_SUCCEEDED--> paid`, the live path said "rejected". The
 * comparison is only useful if it can disagree with production, so production was fixed rather than explained away.
 *
 * **Round 2 (P1-5, P1-6)** made the registration **idempotent** and **additive**, which are the two cases below that the first
 * fix got wrong: a second `createMachineDomain` call re-registered fresh closures (the registry's VER-05 rule then threw, so
 * boot re-entry failed) and `guards` *replaced* the contribution's set (so one extra guard silently unregistered commerce's —
 * the same class of failure as the P0, one layer down).
 *
 * **Parent-failing:** on `7852cef8` the first case throws `ValidationError: Event PAYMENT_SUCCEEDED was rejected in state
 * awaiting_payment`, because no guard is registered at all.
 */

const ORG = "org-guard-registration";

/**
 * **One** contribution for the whole file: each `createCommerceStaticContribution()` call builds fresh guard closures, and the
 * registry refuses a second, *different* function under a claimed name (VER-05) — so a per-test contribution would collide
 * with itself. Production builds it once too.
 */
const COMMERCE = createCommerceStaticContribution();

function tenantSettings(): MachineDomainDeps["tenantSettings"] {
  return { get: async () => ({}) } as unknown as MachineDomainDeps["tenantSettings"];
}

function domain(overrides: Partial<MachineDomainDeps> = {}) {
  const storage = createMemoryMachineStorage();
  return {
    storage,
    domain: createMachineDomain({
      storage,
      commerce: COMMERCE,
      tenantSettings: tenantSettings(),
      ...overrides,
    }),
  };
}

describe("the domain registers the vertical's guards", () => {
  it("the cart's guarded transition moves when the payment matches (it used to be refused as unregistered)", async () => {
    const { storage, domain: machines } = domain();
    await seedMachineDefinitions(storage, ORG, [cartMachineDefinition]);
    const cart = await machines.engine.start(ORG, "cart", {
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
    });
    await machines.engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
    const paid = await machines.engine.transition(ORG, cart.id, "PAYMENT_SUCCEEDED", {
      amount: 2500,
      currency: "CAD",
    });
    expect(paid.currentState).toBe("paid");
    expect(paid.context).toMatchObject({ checkoutAmount: 2500, amount: 2500 });
  });

  it("and still fails closed when the guard refuses", async () => {
    const { storage, domain: machines } = domain();
    await seedMachineDefinitions(storage, ORG, [cartMachineDefinition]);
    const cart = await machines.engine.start(ORG, "cart", {
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
    });
    // To the guarded state first: the guard refuses an event it is not asked about as well, but that refusal is the
    // unhandled-state case, not the guard.
    await machines.engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
    await expect(
      machines.engine.transition(ORG, cart.id, "PAYMENT_SUCCEEDED", { amount: 1, currency: "CAD" }),
    ).rejects.toThrow(/rejected in state awaiting_payment/);
  });

  it("a second createMachineDomain in one process does not throw (P1-5: boot re-entry)", () => {
    // The registry refuses a *different* function under a claimed name (VER-05), and a fresh contribution builds fresh
    // closures — so registration must skip what is already claimed instead of re-registering it.
    expect(() => domain()).not.toThrow();
    expect(() => domain()).not.toThrow();
    expect(registeredGuardNames()).toContain("commerce.payment.matches-checkout");
  });

  it("additions are merged over the contribution's, not substituted for them (P1-6)", async () => {
    const guardedMachine = {
      name: "payout",
      initial: "requested",
      states: {
        requested: {
          on: { approve: { target: "approved", guard: { type: "test.payout.allowed" } } },
        },
        approved: { final: true },
      },
    } as const;
    const storage = createMemoryMachineStorage();
    const machines = createMachineDomain({
      storage,
      commerce: COMMERCE,
      // One addition. Under the old `guards` semantics this *replaced* the contribution's guards, so commerce's predicate
      // silently vanished; the merge keeps both.
      guardAdditions: {
        "test.payout.allowed": () => ({ passed: true, name: "test.payout.allowed" }),
      },
      tenantSettings: tenantSettings(),
    });
    await seedMachineDefinitions(storage, ORG, [guardedMachine as never]);
    const payout = await machines.engine.start(ORG, "payout", {});
    const approved = await machines.engine.transition(ORG, payout.id, "approve");
    expect(approved.currentState).toBe("approved");
    // Commerce's guard is still registered beside the addition.
    expect(registeredGuardNames()).toContain("commerce.payment.matches-checkout");
  });
});
