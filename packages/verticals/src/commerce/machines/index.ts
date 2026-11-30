import cartJson from "./cart.json";
import inventoryJson from "./inventory.json";

/**
 * Commerce state machines — server-owned definitions.
 *
 * These lived in `packages/extensions` (a client package) and both the eval job and the seeding profile reached
 * them by counting `../` from their own compiled location, so a move or a compiled deployment silently broke both
 * (EXT-09). They are typed imports now.
 */
export type CommerceMachineDefinition = {
  name: string;
  initial: string;
  states: Record<
    string,
    { on?: Record<string, { target: string; guard?: unknown }>; final?: boolean }
  >;
};

export const cartMachineDefinition = cartJson as CommerceMachineDefinition;
export const inventoryMachineDefinition = inventoryJson as CommerceMachineDefinition;

export const commerceMachineDefinitions: readonly CommerceMachineDefinition[] = [
  cartMachineDefinition,
  inventoryMachineDefinition,
];

/**
 * The cart states that represent a placed order.
 *
 * This is the one declaration of "which states are orders". It used to be a copy inside `capabilities.ts`, and the copy
 * went stale: `refund_pending` was missing, so `isOrderInstance` rejected such an order and a refund could not be
 * confirmed. It sits beside the definition so a state that is renamed or removed is one edit away, and the test below
 * fails if this list and the machine ever disagree (VER-01).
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
