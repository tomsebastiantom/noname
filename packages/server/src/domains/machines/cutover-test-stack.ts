import type { MachineDefinition } from "@noname/contracts";
import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import { createCommerceStaticContribution } from "@noname/verticals/commerce";
import { createDocumentTransitionComputer } from "../workflows/document-computer";
import type { MachineDocumentResolver } from "../workflows/machine-version-map";
import { createMachineDocumentResolver } from "../workflows/machine-version-map";
import { createMemoryWorkflowStore } from "../workflows/memory-store";
import type { WorkflowRunStore } from "../workflows/ports";
import { translateMachineDefinition } from "../workflows/translate";
import { COMMERCE_GUARD_TRANSLATIONS } from "../workflows/translate-test-helpers";
import { createMachineDomain } from ".";
import type { MachineEngineHooks } from "./engine";
import { createMemoryMachineStorage } from "./memory-storage";
import type { MachineEngine, MachineStorage } from "./ports";
import { createMachineStartPin } from "./start-pin";

/**
 * **The cutover's composition, in memory** — the harness the machine path's tests drive (L31, RFC-WORKFLOW-006 §7 step 5).
 *
 * It exists because the production wiring is now three objects that must agree with each other (the instance store, the
 * published workflow-document store, and the `(machine, version, event) → published definitionId` resolver), and every test
 * of the path needs the same three. Building them per file is how a test ends up proving something the server does not run:
 * `bootstrap.ts` builds exactly this shape from Postgres, and the only difference here is the store behind the ports.
 *
 * It is a **test helper in source**, like `memory-storage.ts`, `domains/workflows/memory-store.ts` and
 * `translate-test-helpers.ts` before it: the repo keeps its in-memory doubles next to the port they stand in for so the
 * doubles cannot drift from the adapter.
 *
 * What it deliberately does NOT do: mock the computer, the engine, the routes or the resolver. Every one of those is the
 * production factory; only the two row stores are in memory.
 */
export interface CutoverTestStackOptions {
  orgId: string;
  /** Every definition **version** the tenant has: one row per `(name, version)`, exactly what the version map reads. */
  definitions: readonly MachineDefinition[];
  /**
   * Publish the translated documents. `false` builds the same stack with the documents stored as drafts — the case that
   * proves a transition cannot execute an unpublished pin (and that there is no XState fallback behind it).
   */
  publish?: boolean;
  /**
   * Publish only these definition versions' documents (default: every version when `publish` is not `false`).
   *
   * The half-published estate is a real state — `define` bumps a definition version, and the documents for it exist as
   * drafts until an operator runs the apply path — so the harness has to be able to build it: that is what makes
   * "a version with some documents is not startable" testable.
   */
  publishVersions?: readonly number[];
  commerce?: CommerceStaticContribution;
  hooks?: MachineEngineHooks;
  now?: () => Date;
}

export interface CutoverTestStack {
  storage: MachineStorage;
  workflowStore: WorkflowRunStore;
  resolver: MachineDocumentResolver;
  domain: ReturnType<typeof createMachineDomain>;
  engine: MachineEngine;
  /** The published `(document name, version)` → definitionId map, as written by this harness. */
  documents: Map<string, string>;
}

export async function createCutoverTestStack(
  options: CutoverTestStackOptions,
): Promise<CutoverTestStack> {
  const now = options.now ?? (() => new Date("2026-12-08T12:00:00.000Z"));
  const publish = options.publish !== false;

  const storage = createMemoryMachineStorage({ now });
  for (const definition of options.definitions) {
    await storage.saveDefinition(options.orgId, definition);
  }

  // **The translated estate**, produced by the same translator the backfill uses and published through the store's own
  // lifecycle (`createDefinition` → `markPublished`), so the resolver sees real rows with real ids.
  const workflowStore = createMemoryWorkflowStore();
  const documents = new Map<string, string>();
  for (const definition of options.definitions) {
    const translated = translateMachineDefinition(definition, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    const version = definition.version ?? 1;
    for (const entry of translated.documents) {
      const row = await workflowStore.createDefinition({
        orgId: options.orgId,
        name: entry.document.name,
        version,
        document: entry.document,
        createdBy: "l31-cutover-harness",
      });
      const versionPublished =
        publish &&
        (options.publishVersions === undefined || options.publishVersions.includes(version));
      if (versionPublished) {
        await workflowStore.markPublished(options.orgId, row.id, now());
        documents.set(`${entry.document.name}\u0000${version}`, row.id);
      }
    }
  }

  // The map's source is `machine_definition_versions` in production (`createMachineDefinitionVersionReader`); in memory it is
  // the rows the storage was seeded with. Same contract, same `truncated` flag.
  const sources = {
    async listDefinitionVersions() {
      return {
        rows: options.definitions.map((definition) => ({
          orgId: options.orgId,
          name: definition.name,
          version: definition.version ?? 1,
          definition,
        })),
        truncated: false,
      };
    },
  };

  const resolver = createMachineDocumentResolver({
    sources,
    workflowDefinitions: workflowStore,
    guards: COMMERCE_GUARD_TRANSLATIONS,
    // No TTL and no miss spacing: a test that publishes a document and then transitions must see it on the next lookup.
    ttlMs: 0,
    missRefreshMs: 0,
  });

  const domain = createMachineDomain({
    storage,
    computer: createDocumentTransitionComputer({ store: workflowStore, resolver, now }),
    // The production start pin: the same map, so a start and its next event cannot disagree (review P1-4).
    startPin: createMachineStartPin(resolver),
    commerce: options.commerce ?? createCommerceStaticContribution(),
    tenantSettings: { get: async () => ({ publishableKey: "store-key" }) } as never,
    ...(options.hooks ? { hooks: options.hooks } : {}),
  });

  return { storage, workflowStore, resolver, domain, engine: domain.engine, documents };
}
