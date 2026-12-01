import { describe, expect, it } from "vitest";
import {
  machineDefinitionDtoSchema,
  machineInstanceDtoSchema,
  machineRouteTable,
} from "./machines";

/**
 * The machines wire shapes (CON-01).
 *
 * These are shape pins: the routes parsed only after this change, so on the parent the file dies resolving `./machines` — the
 * behavioural evidence is the drifted-instance route test. What is pinned here is the wire form and the descriptor paths, because
 * the release round showed how easily a path can be guessed.
 */
const INSTANCE = {
  id: "inst-1",
  orgId: "org-1",
  machineName: "order",
  currentState: "pending",
  context: { total: 42 },
  revision: 3,
  definitionVersion: 1,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
};

describe("machine wire shapes", () => {
  it("describes the paths the router registers", () => {
    // The router mounts at /api/machines; these are its registrations.
    expect(machineRouteTable.definitions.path).toBe("/api/machines/definitions");
    expect(machineRouteTable.cartStart.path).toBe("/api/machines/cart/start");
    expect(machineRouteTable.instances.path).toBe("/api/machines/instances");
    expect(machineRouteTable.instance.path).toBe("/api/machines/instances/:id");
  });

  it("accepts an instance with its context and revision", () => {
    expect(machineInstanceDtoSchema.safeParse(INSTANCE).success).toBe(true);
  });

  it("rejects an instance whose state is not a string", () => {
    expect(machineInstanceDtoSchema.safeParse({ ...INSTANCE, currentState: 42 }).success).toBe(
      false,
    );
  });

  it("accepts a definition with guarded transitions", () => {
    const definition = {
      name: "cart",
      initial: "active",
      version: 1,
      states: {
        active: {
          on: {
            ADD_ITEM: { target: "active", guard: { type: "hasStock" }, actions: ["add"] },
            PAY: { target: "paid" },
          },
        },
        paid: { final: true },
      },
    };

    expect(machineDefinitionDtoSchema.safeParse(definition).success).toBe(true);
    expect(
      machineDefinitionDtoSchema.safeParse({
        ...definition,
        states: { paid: { on: { X: { target: "paid", guard: { type: 42 } } } } },
      }).success,
    ).toBe(false);
  });
});
