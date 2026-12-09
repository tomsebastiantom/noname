import type { MachineDefinition } from "@noname/contracts";
import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";
import {
  buildMachineVersionMap,
  createMachineDocumentResolver,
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

/** The document the translator emits for one `(definition, event)` — what a published row would actually hold. */
function translatedEvent(definition: MachineDefinition, event: string) {
  const translated = translateMachineDefinition(definition, {
    guards: COMMERCE_GUARD_TRANSLATIONS,
  });
  const entry = translated.documents.find((document) => document.event === event);
  if (!entry) throw new Error(`the translation lost ${event}`);
  return entry.document;
}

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

  it("reads every time, so a version published after an earlier retirement is not invisible (round 3, P1-2)", async () => {
    // The round-2 port cached the map for the process lifetime: a version defined or published after the first
    // retirement was invisible to every later one, and an invisible version answers `[]` — which reads as "nothing
    // affected". RFC-005 budgets one version read per retirement, so the port reads every time.
    let rows: BackfillSource[] = [cartV1];
    let definitions: WorkflowDefinitionRow[] = [
      definitionRow("cart-payment-succeeded", 1, "definition-paid-v1"),
    ];
    const port = createMachineRetirementBlastRadius({
      sources: {
        async listDefinitionVersions() {
          return { rows, truncated: false };
        },
      },
      workflowDefinitions: {
        async listDefinitions() {
          return definitions;
        },
      },
      guards: COMMERCE_GUARD_TRANSLATIONS,
      instances: {
        async countPinnedTo() {
          return 4;
        },
      },
    });

    const first = await port.forWorkflowVersion("org-1", "cart-payment-succeeded", 1);
    expect(first).toHaveLength(1);

    // A new version of the machine arrives (the schema is append-only; a migration adds rows while the process runs) and
    // its document is published. The next retirement must see it.
    rows = [cartV1, cartV2];
    definitions = [
      ...definitions,
      // The v2 *document*: a stored row must carry the content the v2 definition translates to, or the plan sees new
      // content and plans a v3.
      definitionRow(
        "cart-payment-succeeded",
        2,
        "definition-paid-v2",
        "published",
        translatedEvent(v2Definition, "PAYMENT_SUCCEEDED"),
      ),
    ];
    const second = await port.forWorkflowVersion("org-1", "cart-payment-succeeded", 2);
    expect(second).toEqual([
      {
        machine: "cart",
        machineVersion: 2,
        documentName: "cart-payment-succeeded",
        workflowVersion: 2,
        instances: 4,
      },
    ]);
  });

  it("answers `null` — not a partial list — when the version read was truncated (round 3, P1-2)", async () => {
    const port = createMachineRetirementBlastRadius({
      sources: {
        async listDefinitionVersions() {
          return { rows: [cartV1], truncated: true };
        },
      },
      workflowDefinitions: {
        async listDefinitions() {
          return [definitionRow("cart-payment-succeeded", 1, "definition-paid-v1")];
        },
      },
      guards: COMMERCE_GUARD_TRANSLATIONS,
      instances: {
        async countPinnedTo() {
          return 9;
        },
      },
    });

    // A truncated estate could hide the very machine version the document serves; `[]` would claim "nothing affected".
    await expect(port.forWorkflowVersion("org-1", "cart-payment-succeeded", 1)).resolves.toBeNull();
  });

  it("answers `null` when a definition in the estate cannot be translated (round 3, P1-2)", async () => {
    const unexpressible: BackfillSource = {
      orgId: "org-1",
      name: "has-actions",
      version: 1,
      definition: {
        name: "has-actions",
        initial: "a",
        states: {
          a: { entry: ["notify"], on: { GO: { target: "b" } } },
          b: { final: true },
        },
      } as MachineDefinition["states"] extends never ? never : MachineDefinition,
    };
    const port = createMachineRetirementBlastRadius({
      sources: {
        async listDefinitionVersions() {
          // `refused > 0`: a machine version is absent from the map, so the map cannot answer for it either.
          return { rows: [cartV1, unexpressible], truncated: false };
        },
      },
      workflowDefinitions: {
        async listDefinitions() {
          return [definitionRow("cart-payment-succeeded", 1, "definition-paid-v1")];
        },
      },
      guards: COMMERCE_GUARD_TRANSLATIONS,
      instances: {
        async countPinnedTo() {
          return 1;
        },
      },
    });

    await expect(port.forWorkflowVersion("org-1", "cart-payment-succeeded", 1)).resolves.toBeNull();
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

/**
 * The **start pin** (L31 round 2, review P1-4): the resolver answers "which version may a new instance start on" from the
 * same cached map, and only for a version whose **every** translated event is published.
 */
describe("the map's start answer (P1-4)", () => {
  /** Every document the translator emits for one definition, as stored rows in the given status. */
  function rowsFor(
    source: BackfillSource,
    status: WorkflowDefinitionRow["status"],
    idPrefix: string,
  ): WorkflowDefinitionRow[] {
    const translated = translateMachineDefinition(source.definition, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    return translated.documents.map((entry) =>
      definitionRow(
        entry.document.name,
        source.version,
        `${idPrefix}-${entry.event}`,
        status,
        entry.document,
      ),
    );
  }

  function resolverWith(
    definitions: readonly WorkflowDefinitionRow[],
    sources: MachineVersionMapDeps["sources"] = {
      async listDefinitionVersions() {
        return { rows: [cartV1, cartV2], truncated: false };
      },
    },
  ) {
    return createMachineDocumentResolver({
      sources,
      workflowDefinitions: {
        async listDefinitions() {
          return definitions;
        },
      },
      guards: COMMERCE_GUARD_TRANSLATIONS,
      ttlMs: 0,
      missRefreshMs: 0,
    });
  }

  it("answers the newest version whose every event is published", async () => {
    // v1 fully published; v2 authored but still drafts — the state `define` + a half-run apply leaves behind.
    const resolver = resolverWith([
      ...rowsFor(cartV1, "published", "v1"),
      ...rowsFor(cartV2, "draft", "v2"),
    ]);
    await expect(resolver.startableVersion({ orgId: "org-1", machine: "cart" })).resolves.toBe(1);
  });

  it("moves to the newest version once every one of its events is published", async () => {
    const resolver = resolverWith([
      ...rowsFor(cartV1, "published", "v1"),
      ...rowsFor(cartV2, "published", "v2"),
    ]);
    await expect(resolver.startableVersion({ orgId: "org-1", machine: "cart" })).resolves.toBe(2);
  });

  it("answers null — never a guess — when the estate read is truncated or the machine has no documents", async () => {
    const truncated = createMachineDocumentResolver({
      sources: {
        async listDefinitionVersions() {
          return { rows: [cartV1], truncated: true };
        },
      },
      workflowDefinitions: {
        async listDefinitions() {
          return rowsFor(cartV1, "published", "v1");
        },
      },
      guards: COMMERCE_GUARD_TRANSLATIONS,
      ttlMs: 0,
      missRefreshMs: 0,
    });
    await expect(
      truncated.startableVersion({ orgId: "org-1", machine: "cart" }),
    ).resolves.toBeNull();

    const nothingPublished = resolverWith(rowsFor(cartV1, "draft", "v1"));
    await expect(
      nothingPublished.startableVersion({ orgId: "org-1", machine: "cart" }),
    ).resolves.toBeNull();
    // A machine the tenant does not have is not startable either.
    await expect(
      nothingPublished.startableVersion({ orgId: "org-1", machine: "inventory_reservation" }),
    ).resolves.toBeNull();
  });
});
