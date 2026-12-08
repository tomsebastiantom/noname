import type { MachineDefinition } from "@noname/contracts";
import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { describe, expect, it, vi } from "vitest";
import {
  buildMachineVersionMap,
  createMachineRetirementBlastRadius,
  indexMachineVersionMap,
  type MachineVersionMapDeps,
} from "./machine-version-map";
import type { WorkflowDefinitionRow } from "./ports";
import { translateMachineDefinition } from "./translate";
import type { BackfillSource } from "./translate-backfill";
import { COMMERCE_GUARD_TRANSLATIONS } from "./translate-test-helpers";

/**
 * P1-4 — the mapping of record must be a **lookup**, derivable at boot, and its inputs must survive RFC-006 §7 step 6.
 *
 * The plan is the source of the mapping (`identity → documentName + workflowVersion`); this module indexes it both ways and
 * fills in the `definitionId` a pinned start needs. The tests are about the two questions the cutover asks:
 *
 * 1. "what serves cart v1 / PAYMENT_SUCCEEDED?" (forward), and
 * 2. "if I retire this document version, which machine versions and how many live instances does it strand?" (backward,
 *    P1-3).
 */

const v2Definition: MachineDefinition = {
  name: "cart",
  initial: "active",
  version: 2,
  states: {
    ...cartMachineDefinition.states,
    paid: {
      on: {
        ...(cartMachineDefinition.states.paid?.on ?? {}),
        ARCHIVE_ORDER: { target: "archived" },
      },
    },
    archived: { final: true },
  },
};

const cartV1: BackfillSource = {
  orgId: "org-1",
  name: "cart",
  version: 1,
  definition: cartMachineDefinition,
};
const cartV2: BackfillSource = {
  orgId: "org-1",
  name: "cart",
  version: 2,
  definition: v2Definition,
};

/** The document the translator emits for cart v1 / PAYMENT_SUCCEEDED — what a published row would actually hold. */
const paidDocument = (() => {
  const translated = translateMachineDefinition(cartMachineDefinition, {
    guards: COMMERCE_GUARD_TRANSLATIONS,
  });
  const entry = translated.documents.find((document) => document.event === "PAYMENT_SUCCEEDED");
  if (!entry) throw new Error("the cart translation lost PAYMENT_SUCCEEDED");
  return entry.document;
})();

function definitionRow(
  name: string,
  version: number,
  id: string,
  status: WorkflowDefinitionRow["status"] = "published",
  document: WorkflowDefinitionRow["document"] = paidDocument,
): WorkflowDefinitionRow {
  return {
    id,
    orgId: "org-1",
    name,
    version,
    status,
    document,
    createdBy: "backfill",
    createdAt: new Date("2026-12-08T12:00:00.000Z"),
    publishedAt: status === "published" ? new Date("2026-12-08T12:00:00.000Z") : null,
  };
}

function deps(
  overrides: Partial<MachineVersionMapDeps> & { sources?: MachineVersionMapDeps["sources"] } = {},
): MachineVersionMapDeps & { sourceReads: () => number } {
  let reads = 0;
  const base: MachineVersionMapDeps = {
    sources: {
      async listDefinitionVersions() {
        reads += 1;
        return { rows: [cartV1, cartV2], truncated: false };
      },
    },
    workflowDefinitions: {
      async listDefinitions() {
        return [definitionRow("cart-payment-succeeded", 1, "definition-paid-v1")];
      },
    },
    guards: COMMERCE_GUARD_TRANSLATIONS,
  };
  return { ...base, ...overrides, sourceReads: () => reads };
}

describe("the machine-version map (P1-4)", () => {
  it("resolves a machine version and event to the document that serves it, with the id when that row exists", async () => {
    const result = await buildMachineVersionMap("org-1", deps());
    const map = indexMachineVersionMap(result.entries);

    const paid = map
      .forMachineVersion("cart", 1)
      .find((entry) => entry.event === "PAYMENT_SUCCEEDED");
    expect(paid).toMatchObject({
      identity: "cart/v1/PAYMENT_SUCCEEDED",
      documentName: "cart-payment-succeeded",
      workflowVersion: 1,
      // The stored row exists, so the pinned start has an id to name (an engine-started run is pinned by id).
      definitionId: "definition-paid-v1",
      action: "reuse",
    });
    // A document nobody has authored yet resolves to *planned* versions with no id: a caller must refuse, not guess.
    const archive = map
      .forMachineVersion("cart", 2)
      .find((entry) => entry.event === "ARCHIVE_ORDER");
    expect(archive).toMatchObject({ action: "create", workflowVersion: 1, definitionId: null });
  });

  it("answers the backward question a retirement asks: which machine versions does this document serve?", async () => {
    const map = indexMachineVersionMap((await buildMachineVersionMap("org-1", deps())).entries);

    expect(map.forWorkflowVersion("cart-payment-succeeded", 1)).toHaveLength(1);
    expect(map.forWorkflowVersion("cart-payment-succeeded", 1)[0]).toMatchObject({
      machine: "cart",
      machineVersion: 1,
    });
    // v2's version of the same document is a different workflow version, so it maps to machine v2.
    expect(map.forWorkflowVersion("cart-payment-succeeded", 2)[0]).toMatchObject({
      machineVersion: 2,
    });
    // A document that is not a translated machine (authored by hand) maps to nothing — an empty answer, not a guess.
    expect(map.forWorkflowVersion("hand-written", 1)).toEqual([]);
  });

  it("reports truncation and refusals instead of implying a complete estate", async () => {
    const result = await buildMachineVersionMap(
      "org-1",
      deps({
        sources: {
          async listDefinitionVersions() {
            return { rows: [cartV1], truncated: true };
          },
        },
      }),
    );
    expect(result.truncated).toBe(true);
    expect(result.refused).toBe(0);
  });
});

describe("the retirement blast radius port (P1-3)", () => {
  it("counts live instances per machine version a workflow version serves, and excludes terminal states", async () => {
    const counted: Array<{ machine: string; version: number; terminalStates: readonly string[] }> =
      [];
    const port = createMachineRetirementBlastRadius({
      ...deps(),
      instances: {
        async countPinnedTo(_orgId, machine, version, terminalStates) {
          counted.push({ machine, version, terminalStates });
          return 3;
        },
      },
    });

    await expect(port.forWorkflowVersion("org-1", "cart-payment-succeeded", 1)).resolves.toEqual([
      {
        machine: "cart",
        machineVersion: 1,
        documentName: "cart-payment-succeeded",
        workflowVersion: 1,
        instances: 3,
      },
    ]);
    // "Live" means "will still transition": the definition's final states are excluded by the reader.
    expect(counted).toEqual([
      {
        machine: "cart",
        version: 1,
        terminalStates: expect.arrayContaining([
          "cancelled",
          "fulfilled",
          "refunded",
          "payment_failed",
        ]),
      },
    ]);
  });

  it("builds the map once per tenant, and does not cache a failed build", async () => {
    const shared = deps();
    const port = createMachineRetirementBlastRadius({
      ...shared,
      instances: {
        async countPinnedTo() {
          return 1;
        },
      },
    });

    await port.forWorkflowVersion("org-1", "cart-payment-succeeded", 1);
    await port.forWorkflowVersion("org-1", "cart-payment-succeeded", 1);
    // Two calls, one read: a retire is rare, and the rows are deterministic.
    expect(shared.sourceReads()).toBe(1); // one build per tenant: the map and the final states come from one read

    let fail = true;
    const flakyRead = vi.fn(async () => {
      if (fail) throw new Error("read failed");
      return { rows: [cartV1], truncated: false };
    });
    const flaky = createMachineRetirementBlastRadius({
      ...shared,
      sources: { listDefinitionVersions: flakyRead },
      instances: {
        async countPinnedTo() {
          return 0;
        },
      },
    });
    await expect(flaky.forWorkflowVersion("org-1", "cart-payment-succeeded", 1)).rejects.toThrow(
      "read failed",
    );
    fail = false;
    // A transient failure must not disable the blast radius for the process lifetime: the retry builds again and answers.
    await expect(flaky.forWorkflowVersion("org-1", "cart-payment-succeeded", 1)).resolves.toEqual([
      {
        machine: "cart",
        machineVersion: 1,
        documentName: "cart-payment-succeeded",
        workflowVersion: 1,
        instances: 0,
      },
    ]);
  });

  it("answers nothing for a document that serves no machine version", async () => {
    const port = createMachineRetirementBlastRadius({
      ...deps(),
      instances: {
        async countPinnedTo() {
          return 7;
        },
      },
    });
    await expect(port.forWorkflowVersion("org-1", "hand-written", 1)).resolves.toEqual([]);
  });
});
