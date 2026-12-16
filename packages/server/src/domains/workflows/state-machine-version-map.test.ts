import type { StateMachineDefinition } from "@noname/contracts";
import { cartStateMachine } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { compileStateMachineDefinition } from "./compile";
import type { CompilationSource } from "./compile-plan-build";
import { COMMERCE_GUARD_TRANSLATIONS } from "./compile-test-helpers";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowDocumentRow } from "./ports";
import {
  buildStateMachineVersionMap,
  createStateMachineDocumentResolver,
  createStateMachineRetirementBlastRadius,
  indexStateMachineVersionMap,
  type StateMachineVersionMapDeps,
} from "./state-machine-version-map";

/**
 * P1-4 — the mapping of record must be a **lookup**, derivable at boot, and its inputs must survive RFC-006 §7 step 6.
 *
 * The plan is the source of the mapping (`identity → documentName + workflowVersion`); this module indexes it both ways and
 * fills in the `documentId` a pinned start needs. The tests are about the two questions the cutover asks:
 *
 * 1. "what serves cart v1 / PAYMENT_SUCCEEDED?" (forward), and
 * 2. "if I retire this document version, which state machine versions and how many live instances does it strand?" (backward,
 *    P1-3).
 */

const v2Definition: StateMachineDefinition = {
  name: "cart",
  initial: "active",
  version: 2,
  states: {
    ...cartStateMachine.states,
    paid: {
      on: {
        ...(cartStateMachine.states.paid?.on ?? {}),
        ARCHIVE_ORDER: { target: "archived" },
      },
    },
    archived: { final: true },
  },
};

const cartV1: CompilationSource = {
  orgId: "org-1",
  name: "cart",
  version: 1,
  definition: cartStateMachine,
};
const cartV2: CompilationSource = {
  orgId: "org-1",
  name: "cart",
  version: 2,
  definition: v2Definition,
};

/** The document the translator emits for one `(definition, event)` — what a published row would actually hold. */
function translatedEvent(definition: StateMachineDefinition, event: string) {
  const translated = compileStateMachineDefinition(definition, {
    guards: COMMERCE_GUARD_TRANSLATIONS,
  });
  const entry = translated.documents.find((document) => document.event === event);
  if (!entry) throw new Error(`the translation lost ${event}`);
  return entry.document;
}

const paidDocument = (() => {
  const translated = compileStateMachineDefinition(cartStateMachine, {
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
  status: WorkflowDocumentRow["status"] = "published",
  document: WorkflowDocumentRow["document"] = paidDocument,
  source: WorkflowDocumentRow["source"] = {
    stateMachine: "cart",
    stateMachineVersion: version,
    event: "PAYMENT_SUCCEEDED",
  },
): WorkflowDocumentRow {
  return {
    id,
    orgId: "org-1",
    workflowId: `wf-${source.stateMachine}-${source.event}`,
    name,
    version,
    status,
    document,
    createdBy: "backfill",
    createdAt: new Date("2026-12-08T12:00:00.000Z"),
    publishedAt: status === "published" ? new Date("2026-12-08T12:00:00.000Z") : null,
    source,
  };
}

function deps(
  overrides: Partial<StateMachineVersionMapDeps> & {
    sources?: StateMachineVersionMapDeps["sources"];
  } = {},
): StateMachineVersionMapDeps & { sourceReads: () => number } {
  let reads = 0;
  const base: StateMachineVersionMapDeps = {
    sources: {
      async listStateMachineVersions() {
        reads += 1;
        return { rows: [cartV1, cartV2], truncated: false };
      },
    },
    workflowDocuments: {
      async listDocuments() {
        return [definitionRow("cart-payment-succeeded", 1, "definition-paid-v1")];
      },
    },
    guards: COMMERCE_GUARD_TRANSLATIONS,
  };
  return { ...base, ...overrides, sourceReads: () => reads };
}

describe("the aggregate-type-version map (P1-4)", () => {
  it("resolves an state machine version and event to the document that serves it, with the id when that row exists", async () => {
    const result = await buildStateMachineVersionMap("org-1", deps());
    const map = indexStateMachineVersionMap(result.entries);

    const paid = map
      .forStateMachineVersion("cart", 1)
      .find((entry) => entry.event === "PAYMENT_SUCCEEDED");
    expect(paid).toMatchObject({
      identity: "cart/v1/PAYMENT_SUCCEEDED",
      documentName: "cart-payment-succeeded",
      workflowVersion: 1,
      // The stored row exists, so the pinned start has an id to name (an engine-started run is pinned by id).
      documentId: "definition-paid-v1",
      action: "reuse",
    });
    // A document nobody has authored yet resolves to *planned* versions with no id: a caller must refuse, not guess.
    const archive = map
      .forStateMachineVersion("cart", 2)
      .find((entry) => entry.event === "ARCHIVE_ORDER");
    expect(archive).toMatchObject({ action: "create", workflowVersion: 1, documentId: null });
  });

  it("answers the backward question a retirement asks: which state machine versions does this document serve?", async () => {
    const map = indexStateMachineVersionMap(
      (await buildStateMachineVersionMap("org-1", deps())).entries,
    );

    expect(map.forWorkflowVersion("wf-cart-PAYMENT_SUCCEEDED", 1)).toHaveLength(1);
    expect(map.forWorkflowVersion("wf-cart-PAYMENT_SUCCEEDED", 1)[0]).toMatchObject({
      stateMachine: "cart",
      typeVersion: 1,
    });
    // v2's version of the same document is a different workflow version, so it maps to state machine v2.
    expect(map.forWorkflowVersion("wf-cart-PAYMENT_SUCCEEDED", 2)[0]).toMatchObject({
      typeVersion: 2,
    });
    // A document that is not a translated aggregate (authored by hand) maps to nothing — an empty answer, not a guess.
    expect(map.forWorkflowVersion("hand-written", 1)).toEqual([]);
  });

  it("reports truncation and refusals instead of implying a complete estate", async () => {
    const result = await buildStateMachineVersionMap(
      "org-1",
      deps({
        sources: {
          async listStateMachineVersions() {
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
  it("counts live instances per state machine version a workflow version serves, and excludes terminal states", async () => {
    const counted: Array<{
      stateMachine: string;
      version: number;
      terminalStates: readonly string[];
    }> = [];
    const port = createStateMachineRetirementBlastRadius({
      ...deps(),
      instances: {
        async countPinnedTo(_orgId, stateMachine, version, terminalStates) {
          counted.push({ stateMachine, version, terminalStates });
          return 3;
        },
      },
    });

    await expect(port.forWorkflowVersion("org-1", "wf-cart-PAYMENT_SUCCEEDED", 1)).resolves.toEqual(
      [
        {
          stateMachine: "cart",
          typeVersion: 1,
          documentName: "cart-payment-succeeded",
          workflowVersion: 1,
          instances: 3,
        },
      ],
    );
    // "Live" means "will still transition": the definition's final states are excluded by the reader.
    expect(counted).toEqual([
      {
        stateMachine: "cart",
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
    let rows: CompilationSource[] = [cartV1];
    let definitions: WorkflowDocumentRow[] = [
      definitionRow("cart-payment-succeeded", 1, "definition-paid-v1"),
    ];
    const port = createStateMachineRetirementBlastRadius({
      sources: {
        async listStateMachineVersions() {
          return { rows, truncated: false };
        },
      },
      workflowDocuments: {
        async listDocuments() {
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

    const first = await port.forWorkflowVersion("org-1", "wf-cart-PAYMENT_SUCCEEDED", 1);
    expect(first).toHaveLength(1);

    // A new version of the aggregate arrives (the schema is append-only; a migration adds rows while the process runs) and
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
    const second = await port.forWorkflowVersion("org-1", "wf-cart-PAYMENT_SUCCEEDED", 2);
    expect(second).toEqual([
      {
        stateMachine: "cart",
        typeVersion: 2,
        documentName: "cart-payment-succeeded",
        workflowVersion: 2,
        instances: 4,
      },
    ]);
  });

  it("answers `null` — not a partial list — when the version read was truncated (round 3, P1-2)", async () => {
    const port = createStateMachineRetirementBlastRadius({
      sources: {
        async listStateMachineVersions() {
          return { rows: [cartV1], truncated: true };
        },
      },
      workflowDocuments: {
        async listDocuments() {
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

    // A truncated estate could hide the very state machine version the document serves; `[]` would claim "nothing affected".
    await expect(
      port.forWorkflowVersion("org-1", "wf-cart-PAYMENT_SUCCEEDED", 1),
    ).resolves.toBeNull();
  });

  it("answers `null` when a definition in the estate cannot be translated (round 3, P1-2)", async () => {
    const unexpressible: CompilationSource = {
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
      } as StateMachineDefinition["states"] extends never ? never : StateMachineDefinition,
    };
    const port = createStateMachineRetirementBlastRadius({
      sources: {
        async listStateMachineVersions() {
          // `refused > 0`: an state machine version is absent from the map, so the map cannot answer for it either.
          return { rows: [cartV1, unexpressible], truncated: false };
        },
      },
      workflowDocuments: {
        async listDocuments() {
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

    await expect(
      port.forWorkflowVersion("org-1", "wf-cart-PAYMENT_SUCCEEDED", 1),
    ).resolves.toBeNull();
  });
  it("answers nothing for a document that serves no state machine version", async () => {
    const port = createStateMachineRetirementBlastRadius({
      ...deps(),
      instances: {
        async countPinnedTo() {
          return 7;
        },
      },
    });
    await expect(port.forWorkflowVersion("org-1", "hand-written-workflow-id", 1)).resolves.toEqual(
      [],
    );
  });
});

/**
 * The **start pin** (L31 round 2, review P1-4): the resolver answers "which version may a new instance start on" from the
 * same cached map, and only for a version whose **every** translated event is published.
 */
describe("the map's start answer (P1-4)", () => {
  /** Every document the translator emits for one definition, as stored rows in the given status. */
  function rowsFor(
    source: CompilationSource,
    status: WorkflowDocumentRow["status"],
    idPrefix: string,
  ): WorkflowDocumentRow[] {
    const translated = compileStateMachineDefinition(source.definition, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    return translated.documents.map((entry) =>
      definitionRow(
        entry.document.name,
        source.version,
        `${idPrefix}-${entry.event}`,
        status,
        entry.document,
        { stateMachine: source.name, stateMachineVersion: source.version, event: entry.event },
      ),
    );
  }

  function resolverWith(
    definitions: readonly WorkflowDocumentRow[],
    sources: StateMachineVersionMapDeps["sources"] = {
      async listStateMachineVersions() {
        return { rows: [cartV1, cartV2], truncated: false };
      },
    },
  ) {
    return createStateMachineDocumentResolver({
      sources,
      workflowDocuments: {
        async listDocuments() {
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
    await expect(resolver.startableVersion({ orgId: "org-1", stateMachine: "cart" })).resolves.toBe(
      1,
    );
  });

  it("moves to the newest version once every one of its events is published", async () => {
    const resolver = resolverWith([
      ...rowsFor(cartV1, "published", "v1"),
      ...rowsFor(cartV2, "published", "v2"),
    ]);
    await expect(resolver.startableVersion({ orgId: "org-1", stateMachine: "cart" })).resolves.toBe(
      2,
    );
  });

  it("answers null — never a guess — when the estate read is truncated or the aggregate has no documents", async () => {
    const truncated = createStateMachineDocumentResolver({
      sources: {
        async listStateMachineVersions() {
          return { rows: [cartV1], truncated: true };
        },
      },
      workflowDocuments: {
        async listDocuments() {
          return rowsFor(cartV1, "published", "v1");
        },
      },
      guards: COMMERCE_GUARD_TRANSLATIONS,
      ttlMs: 0,
      missRefreshMs: 0,
    });
    await expect(
      truncated.startableVersion({ orgId: "org-1", stateMachine: "cart" }),
    ).resolves.toBeNull();

    const nothingPublished = resolverWith(rowsFor(cartV1, "draft", "v1"));
    await expect(
      nothingPublished.startableVersion({ orgId: "org-1", stateMachine: "cart" }),
    ).resolves.toBeNull();
    // An aggregate the tenant does not have is not startable either.
    await expect(
      nothingPublished.startableVersion({ orgId: "org-1", stateMachine: "inventory_reservation" }),
    ).resolves.toBeNull();
  });
});

/**
 * "Publish, then start, without a restart" (L31 round 3, review P2-6).
 *
 * Every other start-pin test builds the resolver with `ttlMs: 0`, which skips the production cache and the miss-refresh branch
 * entirely — the two mechanisms that make a freshly published estate startable without redeploying. This case uses a real TTL
 * and a controllable clock: a miss inside the TTL rebuilds once (`missRefreshMs` spacing), and the spacing itself is asserted
 * so a resolver that rebuilt on *every* start could not pass.
 */
describe("the start answer refreshes inside its TTL", () => {
  it("sees a publish without a restart, and respects the miss-refresh spacing", async () => {
    const store = createMemoryWorkflowStore();
    const translated = compileStateMachineDefinition(cartV1.definition, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    let clock = Date.parse("2026-12-08T12:00:00.000Z");
    const build = (missRefreshMs: number) =>
      createStateMachineDocumentResolver({
        sources: {
          async listStateMachineVersions() {
            return { rows: [cartV1], truncated: false };
          },
        },
        workflowDocuments: store,
        guards: COMMERCE_GUARD_TRANSLATIONS,
        ttlMs: 60_000,
        missRefreshMs,
        now: () => clock,
      });

    // 1. Nothing published yet: the first build caches "not startable".
    const spaced = build(60_000);
    await expect(
      spaced.startableVersion({ orgId: "org-1", stateMachine: "cart" }),
    ).resolves.toBeNull();

    // 2. Publish the whole v1 estate while the process stays up.
    for (const entry of translated.documents) {
      const created = await store.createWorkflow({
        orgId: "org-1",
        name: entry.document.name,
        document: entry.document,
        createdBy: "start-pin-refresh",
        source: { stateMachine: "cart", stateMachineVersion: 1, event: entry.event },
      });
      await store.markPublished("org-1", created.versions[0].id, new Date(clock));
    }

    // 3. Inside the miss-refresh spacing the cached answer stands (two starts do not become two rebuilds).
    await expect(
      spaced.startableVersion({ orgId: "org-1", stateMachine: "cart" }),
    ).resolves.toBeNull();
    clock += 60_001;
    await expect(spaced.startableVersion({ orgId: "org-1", stateMachine: "cart" })).resolves.toBe(
      1,
    );

    // 4. With no spacing (`missRefreshMs: 0`, what the harness uses) the very next call sees the publish.
    const eager = build(0);
    await expect(eager.startableVersion({ orgId: "org-1", stateMachine: "cart" })).resolves.toBe(1);
  });
});

/**
 * Identity Option A: the display label is not the identity. Two source constructs whose generated labels happen to be
 * the same string are two workflows, both planned, both startable — nothing is dropped or merged.
 */
describe("a shared display label never merges two generated workflows", () => {
  const first: CompilationSource = {
    orgId: "org-1",
    name: "a",
    version: 1,
    definition: {
      name: "a",
      initial: "start",
      states: { start: { on: { "b-cc": { target: "done" } } }, done: { final: true } },
    },
  };
  const second: CompilationSource = {
    orgId: "org-1",
    name: "a-b",
    version: 1,
    definition: {
      name: "a-b",
      initial: "start",
      states: { start: { on: { cc: { target: "done" } } }, done: { final: true } },
    },
  };

  it("plans both under the shared label with their own origins", async () => {
    const built = await buildStateMachineVersionMap("org-1", {
      sources: {
        async listStateMachineVersions() {
          return { rows: [first, second], truncated: false };
        },
      },
      workflowDocuments: {
        async listDocuments() {
          return [];
        },
      },
    });
    expect(built.collisions).toBe(0);
    expect(
      built.entries.map((entry) => [entry.stateMachine, entry.event, entry.documentName]),
    ).toEqual([
      ["a", "b-cc", "a-b-cc"],
      ["a-b", "cc", "a-b-cc"],
    ]);
    // Each origin is a separate workflow still to be created.
    expect(new Set(built.entries.map((entry) => entry.identity)).size).toBe(2);
  });

  it("makes both startable once both published, each pinned by its own id", async () => {
    const a = compileStateMachineDefinition(first.definition).documents[0];
    const b = compileStateMachineDefinition(second.definition).documents[0];
    if (!a || !b) throw new Error("fixtures must translate");
    const resolver = createStateMachineDocumentResolver({
      sources: {
        async listStateMachineVersions() {
          return { rows: [first, second], truncated: false };
        },
      },
      workflowDocuments: {
        async listDocuments() {
          return [
            {
              ...definitionRow(a.document.name, 1, "definition-a", "published", a.document, {
                stateMachine: "a",
                stateMachineVersion: 1,
                event: a.event,
              }),
              workflowId: "workflow-a",
            },
            {
              ...definitionRow(b.document.name, 1, "definition-b", "published", b.document, {
                stateMachine: "a-b",
                stateMachineVersion: 1,
                event: b.event,
              }),
              workflowId: "workflow-b",
            },
          ];
        },
      },
      ttlMs: 0,
      missRefreshMs: 0,
    });
    await expect(resolver.startableVersion({ orgId: "org-1", stateMachine: "a" })).resolves.toBe(1);
    await expect(resolver.startableVersion({ orgId: "org-1", stateMachine: "a-b" })).resolves.toBe(
      1,
    );

    const resolvedA = await resolver.resolve({
      orgId: "org-1",
      stateMachine: "a",
      typeVersion: 1,
      event: a.event,
    });
    const resolvedB = await resolver.resolve({
      orgId: "org-1",
      stateMachine: "a-b",
      typeVersion: 1,
      event: b.event,
    });
    expect(resolvedA?.documentId).toBe("definition-a");
    expect(resolvedB?.documentId).toBe("definition-b");
  });
});
