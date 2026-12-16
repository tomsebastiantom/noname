import type { WorkflowDocumentDto, WorkflowDto } from "@noname/contracts/workflows";
import { describe, expect, it } from "vitest";
import {
  draftOf,
  forkDocument,
  forkName,
  groupGeneratedWorkflows,
  liveOf,
  manualWorkflows,
  newestVersion,
  workflowStatus,
} from "./grouping";

function document(overrides: Partial<WorkflowDocumentDto>): WorkflowDocumentDto {
  return {
    id: "def-1",
    orgId: "org-1",
    workflowId: "wf-1",
    name: "welcome-series",
    version: 1,
    status: "published",
    document: { name: "welcome-series", trigger: { event: "x.y" }, steps: [] },
    createdBy: "user-1",
    createdAt: "2026-12-05T09:00:00.000Z",
    publishedAt: "2026-12-05T09:01:00.000Z",
    source: null,
    ...overrides,
  };
}

function workflow(overrides: Partial<WorkflowDto> = {}): WorkflowDto {
  const versions = overrides.versions ?? [document({})];
  return {
    id: "wf-1",
    orgId: "org-1",
    name: "welcome-series",
    createdBy: "user-1",
    createdAt: "2026-12-05T09:00:00.000Z",
    updatedAt: "2026-12-05T09:01:00.000Z",
    source: null,
    ...overrides,
    versions,
  };
}

describe("workflow status summarises the workflow, not a version row", () => {
  it("is Live v3 when a published version has no newer draft", () => {
    expect(
      workflowStatus(workflow({ versions: [document({ version: 3, status: "published" })] })),
    ).toMatchObject({ lifecycle: "live", liveVersion: 3, draftVersion: null });
  });

  it("is Live v3 · draft v4 when a working draft exists beside the live version", () => {
    expect(
      workflowStatus(
        workflow({
          versions: [
            document({ id: "d4", version: 4, status: "draft", publishedAt: null }),
            document({ version: 3 }),
          ],
        }),
      ),
    ).toMatchObject({ lifecycle: "live-with-draft", liveVersion: 3, draftVersion: 4 });
  });

  it("is Draft when never published, Retired when only archived versions remain", () => {
    expect(
      workflowStatus(workflow({ versions: [document({ status: "draft", publishedAt: null })] })),
    ).toMatchObject({
      lifecycle: "draft",
      liveVersion: null,
    });
    expect(
      workflowStatus(workflow({ versions: [document({ status: "archived" })] })),
    ).toMatchObject({
      lifecycle: "retired",
    });
  });

  it("finds the newest version, the draft and the live version regardless of row order", () => {
    const versions = [
      document({ id: "a", version: 1, status: "archived" }),
      document({ id: "b", version: 3, status: "published" }),
      document({ id: "c", version: 4, status: "draft", publishedAt: null }),
      document({ id: "d", version: 2, status: "published" }),
    ];
    const one = workflow({ versions });
    expect(newestVersion(one)?.version).toBe(4);
    expect(draftOf(one)?.id).toBe("c");
    expect(liveOf(one)?.version).toBe(3);
  });
});

describe("manual and generated workflows are two sets by origin, not by label", () => {
  it("keeps manual (source null) workflows for the table, one row per workflow even with the same name", () => {
    const workflows = [
      workflow({ id: "wf-a", name: "Welcome" }),
      workflow({ id: "wf-b", name: "Welcome" }),
      workflow({
        id: "wf-g",
        name: "cart-payment-succeeded",
        source: { stateMachine: "cart", event: "PAYMENT_SUCCEEDED" },
      }),
    ];
    const manual = manualWorkflows(workflows);
    expect(manual.map((entry) => entry.id)).toEqual(["wf-a", "wf-b"]);
    // A duplicate display name never merges two workflows.
    expect(new Set(manual.map((entry) => entry.id)).size).toBe(2);
  });

  it("groups generated workflows by state machine, one event per workflow, the same id across machine versions", () => {
    const generated = [
      workflow({
        id: "wf-cart-paid",
        name: "cart-payment-succeeded",
        source: { stateMachine: "cart", event: "PAYMENT_SUCCEEDED" },
        versions: [
          document({
            id: "paid-v2",
            workflowId: "wf-cart-paid",
            version: 2,
            source: { stateMachine: "cart", stateMachineVersion: 2, event: "PAYMENT_SUCCEEDED" },
          }),
          document({
            id: "paid-v1",
            workflowId: "wf-cart-paid",
            version: 1,
            source: { stateMachine: "cart", stateMachineVersion: 1, event: "PAYMENT_SUCCEEDED" },
          }),
        ],
      }),
      workflow({
        id: "wf-cart-add",
        name: "cart-addtocart",
        source: { stateMachine: "cart", event: "ADD_TO_CART" },
        versions: [
          document({
            id: "add-v1",
            workflowId: "wf-cart-add",
            version: 1,
            source: { stateMachine: "cart", stateMachineVersion: 1, event: "ADD_TO_CART" },
          }),
        ],
      }),
      workflow({
        id: "wf-reserve",
        name: "inventory_reservation-reserve",
        source: { stateMachine: "inventory_reservation", event: "RESERVE" },
      }),
    ];
    const groups = groupGeneratedWorkflows(generated);
    expect(groups.map((group) => group.stateMachine)).toEqual(["cart", "inventory_reservation"]);
    expect(groups[0]?.stateMachineVersion).toBe(2);
    expect(groups[0]?.events.map((entry) => entry.event)).toEqual([
      "ADD_TO_CART",
      "PAYMENT_SUCCEEDED",
    ]);
    // One workflow per event — not one per machine version.
    expect(groups[0]?.events).toHaveLength(2);
    expect(
      groups[0]?.events.find((entry) => entry.event === "PAYMENT_SUCCEEDED")?.workflow.id,
    ).toBe("wf-cart-paid");
  });
});

describe("copy and names under identity Option A", () => {
  it("copies the body verbatim under a new name", () => {
    const body = { name: "welcome-series", trigger: { event: "x.y" }, steps: [] };
    expect(forkDocument(body, "welcome copy")).toEqual({ ...body, name: "welcome copy" });
  });

  it("names a copy in a free-form way — labels may repeat, so no uniqueness is enforced", () => {
    expect(forkName("Welcome")).toBe("Welcome copy");
    expect(forkName("Welcome")).toBe("Welcome copy");
  });
});
