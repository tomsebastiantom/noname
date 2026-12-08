import type { MachineDefinition } from "@noname/contracts";
import { createCommerceStaticContribution } from "@noname/verticals/commerce";
import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";
import { createMachineDomain, type MachineDomainDeps } from "./index";
import { createMemoryMachineStorage, seedMachineDefinitions } from "./memory-storage";

/**
 * **The vertical's guards are registered by the domain** — a P0 the shadow found (L30).
 *
 * The mechanism, with the commit that caused it: `createMachineDomain` took `guards?: Record<string, Guard>` and
 * `bootstrap.ts` passed `commerceStatic.guards` — until `52abc684` ("every commerce wiring reads the vertical's manifest")
 * rewrote that call and dropped the `guards:` line. From then on **nothing** in production called `registerGuard`:
 * `xstateTransitionComputer` reads an absent guard as `false` (it fails closed, correctly), so every guarded transition was
 * refused as if the event were not allowed. Nothing failed, because a refusal is a legal answer — the cart simply could not
 * be paid for.
 *
 * How it was found: the shadow (RFC-WORKFLOW-006 §7 step 4) compared the live XState computer with the document computer on
 * the money path; the document said `awaiting_payment --PAYMENT_SUCCEEDED--> paid`, the live path said "rejected". The
 * comparison is only useful if it can disagree with production, so production was fixed rather than explained away.
 *
 * The fix: the domain registers the guards of the contribution it is already given, so the wiring is one value and cannot be
 * half-passed again. The override stays for a test or a second vertical.
 *
 * **Parent-failing:** on `7852cef8` the first case throws `ValidationError: Event PAYMENT_SUCCEEDED was rejected in state
 * awaiting_payment`, because no guard is registered at all.
 */

const ORG = "org-guard-registration";

/**
 * **One** contribution for the whole file: egisterGuard refuses a second, different function under a claimed name (VER-05),
 * and each createCommerceStaticContribution() call builds fresh guard closures — so a per-test contribution would collide with
 * itself. Production builds it once too.
 */
const COMMERCE = createCommerceStaticContribution();

function tenantSettings(): MachineDomainDeps["tenantSettings"] {
  return { get: async () => ({}) } as unknown as MachineDomainDeps["tenantSettings"];
}

describe("the domain registers the vertical's guards", () => {
  it("the cart's guarded transition moves when the payment matches (it used to be refused as unregistered)", async () => {
    const storage = createMemoryMachineStorage();
    await seedMachineDefinitions(storage, ORG, [cartMachineDefinition]);
    const domain = createMachineDomain({
      storage,
      commerce: COMMERCE,
      tenantSettings: tenantSettings(),
    });
    const cart = await domain.engine.start(ORG, "cart", {
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
    });
    await domain.engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
    const paid = await domain.engine.transition(ORG, cart.id, "PAYMENT_SUCCEEDED", {
      amount: 2500,
      currency: "CAD",
    });
    expect(paid.currentState).toBe("paid");
    expect(paid.context).toMatchObject({ checkoutAmount: 2500, amount: 2500 });
  });

  it("and still fails closed when the guard refuses", async () => {
    const storage = createMemoryMachineStorage();
    await seedMachineDefinitions(storage, ORG, [cartMachineDefinition]);
    const domain = createMachineDomain({
      storage,
      commerce: COMMERCE,
      tenantSettings: tenantSettings(),
    });
    const cart = await domain.engine.start(ORG, "cart", {
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
    });
    // To the guarded state first: the guard refuses an event it is not asked about as well, but that refusal is the
    // unhandled-state case, not the guard.
    await domain.engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
    await expect(
      domain.engine.transition(ORG, cart.id, "PAYMENT_SUCCEEDED", { amount: 1, currency: "CAD" }),
    ).rejects.toThrow(/rejected in state awaiting_payment/);
  });

  it("an override replaces the contribution's guards rather than colliding with them", async () => {
    // The override path is what a test or a second vertical uses. A distinct guard **name** here, because the registry's
    // VER-05 rule is real: two different functions may not claim one name (that is what the previous cases registered).
    const guardedMachine: MachineDefinition = {
      name: "payout",
      initial: "requested",
      states: {
        requested: {
          on: { approve: { target: "approved", guard: { type: "test.payout.allowed" } } },
        },
        approved: { final: true },
      },
    };
    const storage = createMemoryMachineStorage();
    await seedMachineDefinitions(storage, ORG, [guardedMachine]);
    const domain = createMachineDomain({
      storage,
      commerce: COMMERCE,
      guards: { "test.payout.allowed": () => ({ passed: true, name: "test.payout.allowed" }) },
      tenantSettings: tenantSettings(),
    });
    const payout = await domain.engine.start(ORG, "payout", {});
    const approved = await domain.engine.transition(ORG, payout.id, "approve");
    expect(approved.currentState).toBe("approved");
  });
});
