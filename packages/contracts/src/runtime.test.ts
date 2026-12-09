import { describe, expect, it } from "vitest";
import {
  aggregateInstanceDtoSchema,
  aggregateTypeDefinitionDtoSchema,
  runtimeRouteTable,
} from "./runtime";

/**
 * The runtime wire shapes (CON-01).
 *
 * These are shape pins: the routes parsed only after this change, so on the parent the file dies resolving `./runtime` — the
 * behavioural evidence is the drifted-instance route test. What is pinned here is the wire form and the descriptor paths, because
 * the release round showed how easily a path can be guessed.
 */
const INSTANCE = {
  id: "inst-1",
  orgId: "org-1",
  aggregateType: "order",
  currentState: "pending",
  context: { total: 42 },
  revision: 3,
  typeVersion: 1,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
};

describe("aggregate wire shapes", () => {
  it("describes the paths the router registers", () => {
    // The router mounts at /api/runtime; these are its registrations.
    expect(runtimeRouteTable.definitions.path).toBe("/api/runtime/definitions");
    expect(runtimeRouteTable.cartStart.path).toBe("/api/runtime/cart/start");
    expect(runtimeRouteTable.instances.path).toBe("/api/runtime/instances");
    expect(runtimeRouteTable.instance.path).toBe("/api/runtime/instances/:id");
  });

  it("accepts an instance with its context and revision", () => {
    expect(aggregateInstanceDtoSchema.safeParse(INSTANCE).success).toBe(true);
  });

  it("rejects an instance whose state is not a string", () => {
    expect(aggregateInstanceDtoSchema.safeParse({ ...INSTANCE, currentState: 42 }).success).toBe(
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

    expect(aggregateTypeDefinitionDtoSchema.safeParse(definition).success).toBe(true);
    expect(
      aggregateTypeDefinitionDtoSchema.safeParse({
        ...definition,
        states: { paid: { on: { X: { target: "paid", guard: { type: 42 } } } } },
      }).success,
    ).toBe(false);
  });
});
