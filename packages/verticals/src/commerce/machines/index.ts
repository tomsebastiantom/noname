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
