import type { WorkflowDocumentDto } from "@noname/contracts/workflows";
import { describe, expect, it } from "vitest";
import { forkDocument, forkName, groupWorkflowDocuments } from "./grouping";

function document(overrides: Partial<WorkflowDocumentDto>): WorkflowDocumentDto {
  return {
    id: "def-1",
    orgId: "org-1",
    name: "cart-addtocart",
    version: 1,
    status: "published",
    document: { name: "cart-addtocart", trigger: { event: "cart.addtocart" }, steps: [] },
    createdBy: "user-1",
    createdAt: "2026-12-05T09:00:00.000Z",
    publishedAt: "2026-12-05T09:01:00.000Z",
    source: null,
    ...overrides,
  };
}

describe("groupWorkflowDocuments", () => {
  it("groups compiled documents by state machine version and keeps manual ones separate", () => {
    const groups = groupWorkflowDocuments([
      document({
        id: "a",
        name: "cart-addtocart",
        source: { stateMachine: "cart", stateMachineVersion: 1, event: "ADD_TO_CART" },
      }),
      document({
        id: "b",
        name: "cart-payment-succeeded",
        source: { stateMachine: "cart", stateMachineVersion: 1, event: "PAYMENT_SUCCEEDED" },
      }),
      document({ id: "c", name: "welcome-series" }),
      document({
        id: "d",
        name: "inventory-reservation-reserve-item",
        source: {
          stateMachine: "inventory_reservation",
          stateMachineVersion: 1,
          event: "RESERVE",
        },
      }),
    ]);
    expect(groups.compiled.map((group) => group.stateMachine)).toEqual([
      "cart",
      "inventory_reservation",
    ]);
    expect(groups.compiled[0]?.documents.map((row) => row.source?.event)).toEqual([
      "ADD_TO_CART",
      "PAYMENT_SUCCEEDED",
    ]);
    expect(groups.compiled[0]?.publishedCount).toBe(2);
    expect(groups.manual.map((row) => row.name)).toEqual(["welcome-series"]);
  });

  it("keeps versions of one machine in separate groups, newest first", () => {
    const groups = groupWorkflowDocuments([
      document({
        id: "a",
        source: { stateMachine: "cart", stateMachineVersion: 1, event: "ADD_TO_CART" },
      }),
      document({
        id: "b",
        name: "cart-addtocart",
        version: 2,
        status: "draft",
        source: { stateMachine: "cart", stateMachineVersion: 2, event: "ADD_TO_CART" },
      }),
    ]);
    expect(groups.compiled.map((group) => group.stateMachineVersion)).toEqual([2, 1]);
    expect(groups.compiled[1]?.latestPublishedAt).toBe("2026-12-05T09:01:00.000Z");
  });
});

describe("copying a generated document", () => {
  it("copies the body verbatim under a new name", () => {
    const original = document({ name: "cart-addtocart" });
    const copy = forkDocument(original, "my-cart");
    expect(copy.name).toBe("my-cart");
    expect(copy.trigger).toEqual({ event: "cart.addtocart" });
    expect(original.document.name).toBe("cart-addtocart");
  });

  it("picks a non-colliding copy name", () => {
    expect(forkName("cart-addtocart", ["cart-addtocart"])).toBe("cart-addtocart-copy");
    expect(forkName("cart-addtocart", ["cart-addtocart-copy"])).toBe("cart-addtocart-copy-2");
  });

  it("keeps a long copy name inside the document-name limit", () => {
    const long = `${"a".repeat(60)}bcde`;
    const copy = forkName(long, []);
    expect(copy.length).toBeLessThanOrEqual(64);
    expect(copy.endsWith("-copy")).toBe(true);
    expect(/^[a-z][a-z0-9-]{1,63}$/.test(copy)).toBe(true);
  });
});
