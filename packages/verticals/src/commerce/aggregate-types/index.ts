import cartJson from "./cart.json";
import inventoryJson from "./inventory.json";

/**
 * Commerce state machine runtimes — server-owned definitions.
 *
 * These lived in `packages/extensions` (a client package) and both the eval job and the seeding profile reached
 * them by counting `../` from their own compiled location, so a move or a compiled deployment silently broke both
 * (EXT-09). They are typed imports now.
 */
/**
 * The state machine definition is a shared contract (SRV-EX-01, completed by VER-05): `@noname/contracts` is a dependency of both the vertical and the server, so the shape is
 * declared once and the JSON this package owns is typed by it. The server-side assignability test that guarded the former mirror stays as a belt.
 */
export type CommerceStateMachineDefinition = import("@noname/contracts").StateMachineDefinition;

export const cartStateMachine = cartJson as CommerceStateMachineDefinition;
export const inventoryStateMachine = inventoryJson as CommerceStateMachineDefinition;

/**
 * The cart state machine's name and the state that means "checkout completed".
 *
 * Core code used to spell both by hand (`stateMachine !== "cart"`, `currentState !== "paid"`) in the provider-event worker
 * and the scoped route lane, so renaming a state in `cart.json` left core comparing against a string that no longer
 * existed (VER-03). These are the same declaration, read by both sides.
 */
export const CART_STATE_MACHINE = cartStateMachine.name;
export const CART_PAID_STATE = "paid" as const;

export const commerceStateMachines: readonly CommerceStateMachineDefinition[] = [
  cartStateMachine,
  inventoryStateMachine,
];

/**
 * The cart states that represent a placed order.
 *
 * This is the one declaration of "which states are orders". It used to be a copy inside `capabilities.ts`, and the copy
 * went stale: `refund_pending` was missing, so `isOrderInstance` rejected such an order and a refund could not be
 * confirmed. It sits beside the definition so a state that is renamed or removed is one edit away, and the test below
 * fails if this list and the state machine ever disagree (VER-01).
 */
export const cartOrderStates = [
  "paid",
  "cancelled",
  "fulfilled",
  "refund_pending",
  "refunded",
  "payment_failed",
] as const;

export type CartOrderState = (typeof cartOrderStates)[number];

/**
 * The guard's declared equivalence lives beside these definitions, not in the server's test fixtures
 * (RFC-WORKFLOW-006 §7 step 1, L29): the predicate it claims to equal is in `../capabilities.ts`, one directory up, and
 * the differential test that runs both over a recorded corpus is `guard-equivalence.test.ts` here.
 */
export {
  CART_GUARD_CORPUS,
  CART_GUARD_DIVERGENCE_CLASSES,
  CART_GUARD_DROPPED_CLASSES,
  CART_GUARD_EQUIVALENCE,
  CART_PAYMENT_GUARD_NAME,
  type CartGuardCase,
  type CartGuardDivergence,
  type CartGuardDivergenceClass,
  classifyCartGuardCase,
  declaredCartGuardVerdict,
} from "./guard-equivalence";
