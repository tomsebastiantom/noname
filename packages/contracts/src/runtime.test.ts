import { describe, expect, it } from "vitest";
import {
  runtimeRouteTable,
  stateMachineDefinitionDtoSchema,
  stateMachineInstanceDtoSchema,
  stateMachineInstancesDtoSchema,
  stateMachinePublishDtoSchema,
  stateMachinesDtoSchema,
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
  stateMachine: "order",
  currentState: "pending",
  context: { total: 42 },
  revision: 3,
  typeVersion: 1,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
};

describe("state machine wire shapes", () => {
  it("describes the paths the router registers", () => {
    // The router mounts at /api/runtime; these are its registrations.
    expect(runtimeRouteTable.definitions.path).toBe("/api/runtime/definitions");
    expect(runtimeRouteTable.cartStart.path).toBe("/api/runtime/cart/start");
    expect(runtimeRouteTable.instances.path).toBe("/api/runtime/instances");
    expect(runtimeRouteTable.instance.path).toBe("/api/runtime/instances/:id");
  });

  it("describes the publish action and its counts", () => {
    // RFC-WORKFLOW-008 §4: publishing a version returns what the compile did, not just the version's id.
    expect(runtimeRouteTable.publish.method).toBe("POST");
    expect(runtimeRouteTable.publish.path).toBe("/api/runtime/definitions/:name/publish");

    const published = {
      stateMachine: "cart",
      version: 1,
      published: 13,
      reused: 0,
      unchanged: 0,
      refused: [],
    };
    expect(stateMachinePublishDtoSchema.safeParse(published).success).toBe(true);
    // A count the server forgot is a shape error, not a silent zero.
    expect(
      stateMachinePublishDtoSchema.safeParse({ ...published, published: undefined }).success,
    ).toBe(false);
    expect(stateMachinePublishDtoSchema.safeParse({ ...published, refused: [42] }).success).toBe(
      false,
    );
  });

  it("accepts an instance with its context and revision", () => {
    expect(stateMachineInstanceDtoSchema.safeParse(INSTANCE).success).toBe(true);
  });

  it("wraps the instance and definition lists in the shared strict cursor page", () => {
    const definition = {
      name: "cart",
      initial: "active",
      version: 1,
      states: { active: { final: true } },
    };
    expect(stateMachineInstancesDtoSchema.parse({ items: [INSTANCE], nextCursor: "next" })).toEqual(
      { items: [INSTANCE], nextCursor: "next" },
    );
    expect(stateMachinesDtoSchema.parse({ items: [definition], nextCursor: null })).toEqual({
      items: [definition],
      nextCursor: null,
    });
    // The old bare arrays and any stale page metadata are not accepted.
    expect(stateMachineInstancesDtoSchema.safeParse([INSTANCE]).success).toBe(false);
    expect(stateMachinesDtoSchema.safeParse([definition]).success).toBe(false);
    expect(
      stateMachineInstancesDtoSchema.safeParse({ items: [], nextCursor: null, total: 0 }).success,
    ).toBe(false);
    expect(
      stateMachinesDtoSchema.safeParse({ items: [], nextCursor: null, offset: 0 }).success,
    ).toBe(false);
  });

  it("rejects an instance whose state is not a string", () => {
    expect(stateMachineInstanceDtoSchema.safeParse({ ...INSTANCE, currentState: 42 }).success).toBe(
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

    expect(stateMachineDefinitionDtoSchema.safeParse(definition).success).toBe(true);
    expect(
      stateMachineDefinitionDtoSchema.safeParse({
        ...definition,
        states: { paid: { on: { X: { target: "paid", guard: { type: 42 } } } } },
      }).success,
    ).toBe(false);
  });
});
